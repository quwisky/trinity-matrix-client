import { beforeEach, describe, expect, it, vi } from 'vitest';

const { on, showMessage } = vi.hoisted(() => ({
  on: vi.fn(),
  showMessage: vi.fn(),
}));
vi.mock('electron', () => ({ app: { on, getLocale: () => 'en-US' } }));
vi.mock('./message-box', () => ({ showMessage }));

const work = { subjectName: 'Alice', issuerName: 'Work CA', fingerprint: 'a' };
const home = { subjectName: 'Alice', issuerName: 'Home CA', fingerprint: 'b' };

describe('client certificate requests', () => {
  let request: (host: string) => {
    preventDefault: ReturnType<typeof vi.fn>;
    answer: Promise<unknown[]>;
  };

  beforeEach(async () => {
    vi.resetModules();
    on.mockReset();
    showMessage.mockReset();
    (await import('./client-certificate')).registerClientCertificatePrompt();
    const [event, listener] = on.mock.calls[0];
    expect(event).toBe('select-client-certificate');
    request = (host) => {
      const preventDefault = vi.fn();
      const answer = new Promise<unknown[]>((resolve) =>
        listener(
          { preventDefault },
          null,
          host,
          [work, home],
          (...args: unknown[]) => resolve(args),
        ),
      );
      return { preventDefault, answer };
    };
  });

  it('sends the certificate the person picks for the server', async () => {
    showMessage.mockResolvedValue({ response: 1 });
    const { preventDefault, answer } = request('hs.example:443');

    expect(preventDefault).toHaveBeenCalledOnce();
    expect(await answer).toEqual([home]);
    expect(showMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: 'hs.example:443 asks for a certificate',
        buttons: ['Alice (Work CA)', 'Alice (Home CA)', 'Don’t Send'],
        defaultId: 2,
        cancelId: 2,
      }),
    );
  });

  it('sends none when the person declines or the question cannot be shown', async () => {
    showMessage.mockResolvedValueOnce({ response: 2 });
    expect(await request('one.example:443').answer).toEqual([]);

    showMessage.mockRejectedValueOnce(new Error('no window'));
    expect(await request('two.example:443').answer).toEqual([]);
  });

  it('asks once per server, also for requests made while the question is open', async () => {
    showMessage.mockResolvedValue({ response: 0 });
    const both = [request('hs.example:443'), request('hs.example:443')];

    expect(await Promise.all(both.map(({ answer }) => answer))).toEqual([
      [work],
      [work],
    ]);
    expect(await request('hs.example:443').answer).toEqual([work]);
    expect(showMessage).toHaveBeenCalledOnce();

    await request('other.example:443').answer;
    expect(showMessage).toHaveBeenCalledTimes(2);
  });
});
