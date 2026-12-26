import { DehydratedDeviceManager } from 'matrix-js-sdk/lib/rust-crypto/DehydratedDeviceManager';
import { MatrixError } from 'matrix-js-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** The SDK's manager, as patched, on a fake homeserver and crypto machine. */
function setup(
  answers: (path: string, page: string | undefined) => unknown,
  rehydrate: () => unknown = () => ({
    receiveEvents: async () => [],
    free: () => undefined,
  }),
) {
  const upload = vi.fn(async () => undefined);
  const manager = new DehydratedDeviceManager(
    { info: vi.fn(), error: vi.fn() } as never,
    {
      dehydratedDevices: () => ({
        free: () => undefined,
        getDehydratedDeviceKey: async () => ({}),
        rehydrate: async () => rehydrate(),
        create: async () => ({
          keysForUpload: async () => ({}),
          free: () => undefined,
        }),
      }),
    } as never,
    {
      authedRequest: async (
        _method: string,
        path: string,
        query?: { from?: string },
      ) => answers(path, query?.from),
    } as never,
    { makeOutgoingRequest: upload } as never,
    {} as never,
  );
  managers.push(manager);
  return { manager, upload };
}

const managers: DehydratedDeviceManager[] = [];
afterEach(() => managers.splice(0).forEach((manager) => manager.stop()));

const DEVICE = { device_id: 'DEHYDRATED', device_data: {} };
const isEvents = (path: string) => path.endsWith('/events');

// Uploading a new dehydrated device makes the server delete the old one with its queue.
describe('the matrix-js-sdk patch for dehydrated devices', () => {
  it('keeps the device on the server when it cannot be read', async () => {
    const { manager, upload } = setup(() => {
      throw new TypeError('Failed to fetch');
    });

    await expect(manager.start()).rejects.toThrow('Failed to fetch');
    expect(upload).not.toHaveBeenCalled();
  });

  it('keeps the device on the server when a later page of its queue fails', async () => {
    const { manager, upload } = setup((path, page) => {
      if (!isEvents(path)) return DEVICE;
      if (page) throw new TypeError('Failed to fetch');
      return { events: [{}], next_batch: 'second' };
    });

    await expect(manager.start()).rejects.toThrow('Failed to fetch');
    expect(upload).not.toHaveBeenCalled();
  });

  it('replaces the device once its whole queue has arrived', async () => {
    const { manager, upload } = setup((path) =>
      isEvents(path) ? { events: [] } : DEVICE,
    );

    await manager.start();
    expect(upload).toHaveBeenCalledOnce();
  });

  it('replaces a device that this key can never open', async () => {
    const { manager, upload } = setup(
      () => DEVICE,
      () => {
        throw new Error('The pickle could not be decrypted');
      },
    );

    await manager.start();
    expect(upload).toHaveBeenCalledOnce();
  });

  it('uploads the first device when the server has none', async () => {
    const { manager, upload } = setup(() => {
      throw new MatrixError({ errcode: 'M_NOT_FOUND' }, 404);
    });

    await manager.start();
    expect(upload).toHaveBeenCalledOnce();
  });
});
