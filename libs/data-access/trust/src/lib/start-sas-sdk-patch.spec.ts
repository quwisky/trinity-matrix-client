import * as wasm from '@matrix-org/matrix-sdk-crypto-wasm';
import {
  RustSASVerifier,
  RustVerificationRequest,
} from 'matrix-js-sdk/lib/rust-crypto/verification';
import { firstValueFrom, Subject } from 'rxjs';

/** matrix-js-sdk's request, as patched, on a stand-in for the crypto machine's side of it. */
function setup() {
  const sas = Object.assign(Object.create(wasm.Sas.prototype), {
    registerChangesCallback: () => undefined,
  }) as wasm.Sas;
  let current: wasm.Sas | undefined;
  let changed: () => Promise<void> = async () => undefined;
  const startSas = vi.fn(async () => {
    current = sas;
    await changed();
    return undefined;
  });
  const devices = new Subject<object>();
  const request = new RustVerificationRequest(
    {} as never,
    { getDevice: () => firstValueFrom(devices) } as never,
    {
      otherDeviceId: 'OTHER',
      otherUserId: '@kim:example.org',
      getVerification: () => current,
      registerChangesCallback: (callback: () => Promise<void>) =>
        (changed = callback),
      startSas,
    } as never,
    {} as never,
    [],
  );
  return {
    request,
    startSas,
    devices,
    otherSideStarts: () => {
      current = sas;
      return changed();
    },
  };
}

describe('starting an emoji comparison', () => {
  it('starts one when the other side has not', async () => {
    const { request, startSas, devices } = setup();

    const started = request.startVerification('m.sas.v1');
    devices.next({});

    await expect(started).resolves.toBeInstanceOf(RustSASVerifier);
    expect(startSas).toHaveBeenCalledOnce();
  });

  it('joins the one the other side started a moment earlier', async () => {
    const { request, startSas, devices, otherSideStarts } = setup();

    const started = request.startVerification('m.sas.v1');
    await otherSideStarts();
    devices.next({});

    await expect(started).resolves.toBeInstanceOf(RustSASVerifier);
    expect(startSas).not.toHaveBeenCalled();
  });
});
