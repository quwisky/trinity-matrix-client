import { Subject, of, type Observable } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { TrnDialogRef } from '@trinity/components/overlay';
import {
  IdentityServerService,
  type PendingPublish,
  type PublishCheckResult,
  type PublishResult,
} from '@trinity/data-access/contact-addresses';
import { fireEvent, render, screen } from '@trinity/testing';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { PublishEmailDialogComponent } from './publish-email-dialog.component';

const ALICE = '@alice:example.org';
const URL = 'https://vector.im';
const PENDING: PendingPublish = {
  accountId: ALICE,
  url: URL,
  address: 'a@b.c',
  sid: 's',
  clientSecret: 'c',
  sendAttempt: 1,
};

async function setup(
  first?: Observable<PublishCheckResult>,
  address = 'a@b.c',
) {
  const identity = {
    sendPublishCheck: vi.fn(
      (): Observable<PublishCheckResult> =>
        first ?? of({ kind: 'sent', pending: PENDING }),
    ),
    resendPublishCheck: vi.fn((): Observable<PublishCheckResult> =>
      of({ kind: 'sent', pending: { ...PENDING, sendAttempt: 2 } }),
    ),
    publish: vi.fn((): Observable<PublishResult> => of({ kind: 'published' })),
    submitPublishCode: vi.fn((): Observable<unknown> =>
      of({ kind: 'verified' } as const),
    ),
  };
  const close = vi.fn();
  const rendered = await render(PublishEmailDialogComponent, {
    inputs: { accountId: ALICE, url: URL, address },
    providers: [
      provideI18nTesting(['common', 'settings']),
      { provide: IdentityServerService, useValue: identity },
      { provide: TrnDialogRef, useValue: { close, titleId: 't' } },
    ],
  });
  await rendered.fixture.whenStable();
  rendered.fixture.detectChanges();
  return { ...rendered, identity, close };
}

describe('PublishEmailDialogComponent', () => {
  it('sends the link when it opens and shows the host-named body', async () => {
    const { identity, container } = await setup();

    expect(identity.sendPublishCheck).toHaveBeenCalledWith(ALICE, URL, 'a@b.c');
    expect(
      screen.getByRole('heading', { name: 'Check your email' }),
    ).toBeTruthy();
    expect(screen.getByTestId('publish-email-sent').textContent).toContain(
      'vector.im sent a link to a@b.c. Open it, then select Continue.',
    );
    expect(container.querySelector('#publish-email-body')).toBeTruthy();
  });

  it('shows why sending failed and offers Close', async () => {
    const { close } = await setup(
      of({ kind: 'refused', reason: 'unreachable' } as const),
    );

    expect(screen.getByTestId('publish-email-stopped').textContent).toContain(
      'Trinity Chat couldn’t reach vector.im. Try again later.',
    );
    fireEvent.click(screen.getByTestId('publish-email-close'));
    expect(close).toHaveBeenCalled();
  });

  it('Continue publishes and closes with published', async () => {
    const { identity, close } = await setup();

    fireEvent.click(screen.getByTestId('publish-email-continue'));

    expect(identity.publish).toHaveBeenCalledWith(PENDING);
    expect(close).toHaveBeenCalledWith({ kind: 'published' });
  });

  it('stays on the step with the not-opened line when not verified', async () => {
    const { identity, fixture, close } = await setup();
    identity.publish.mockReturnValueOnce(
      of({ kind: 'not-verified', pending: PENDING }),
    );

    fireEvent.click(screen.getByTestId('publish-email-continue'));
    fixture.detectChanges();

    expect(
      screen.getByTestId('publish-email-not-verified').textContent,
    ).toContain('That link hasn’t been opened yet.');
    expect(close).not.toHaveBeenCalled();
  });

  it('Resend asks for a fresh link and says so', async () => {
    const { identity, fixture } = await setup();

    fireEvent.click(screen.getByTestId('publish-email-resend'));
    fixture.detectChanges();

    expect(identity.resendPublishCheck).toHaveBeenCalledWith(PENDING);
    expect(screen.getByTestId('publish-email-resent').textContent).toContain(
      'We sent a new link to a@b.c.',
    );
  });

  it('ignores Continue while a publish is in flight', async () => {
    const { identity, fixture } = await setup();
    identity.publish.mockReturnValueOnce(new Subject<PublishResult>());

    fireEvent.click(screen.getByTestId('publish-email-continue'));
    fixture.detectChanges();
    fireEvent.click(screen.getByTestId('publish-email-continue'));

    expect(identity.publish).toHaveBeenCalledTimes(1);
  });

  it('keeps Continue possible after a brief failure', async () => {
    const { identity, fixture } = await setup();
    identity.publish.mockReturnValueOnce(
      of({ kind: 'refused', reason: 'unreachable' } as const),
    );

    fireEvent.click(screen.getByTestId('publish-email-continue'));
    fixture.detectChanges();

    expect(
      screen.getByTestId('publish-email-resend-error').textContent,
    ).toContain('Trinity Chat couldn’t reach vector.im. Try again later.');
    expect(
      (screen.getByTestId('publish-email-continue') as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });
});

describe('PublishEmailDialogComponent for a phone number', () => {
  const PHONE = { ...PENDING, address: '36301234567' };
  const enterCode = async (
    test: Awaited<ReturnType<typeof setup>>,
    value: string,
  ) => {
    fireEvent.input(screen.getByTestId('publish-email-code'), {
      target: { value },
    });
    fireEvent.click(screen.getByTestId('publish-email-continue'));
    await test.fixture.whenStable();
    test.fixture.detectChanges();
  };
  const phoneSetup = () =>
    setup(of({ kind: 'sent', pending: PHONE }), '36301234567');

  it('asks for the code the identity server texted', async () => {
    const test = await phoneSetup();

    expect(test.identity.sendPublishCheck).toHaveBeenCalledWith(
      ALICE,
      URL,
      '36301234567',
    );
    expect(
      screen.getByRole('heading', { name: 'Enter the code' }),
    ).toBeTruthy();
    expect(screen.getByTestId('publish-email-sent').textContent).toContain(
      'vector.im texted a code to +36301234567. Enter it, then select Continue.',
    );
  });

  it('submits the code, then publishes and closes', async () => {
    const test = await phoneSetup();

    await enterCode(test, '1234');

    expect(test.identity.submitPublishCode).toHaveBeenCalledWith(PHONE, '1234');
    expect(test.identity.publish).toHaveBeenCalledWith(PHONE);
    expect(test.close).toHaveBeenCalledWith({ kind: 'published' });
  });

  it('keeps the step open and does not publish on a wrong code', async () => {
    const test = await phoneSetup();
    test.identity.submitPublishCode.mockReturnValueOnce(
      of({ kind: 'refused', reason: 'wrong-code' } as const),
    );

    await enterCode(test, '0000');

    expect(test.identity.publish).not.toHaveBeenCalled();
    expect(test.close).not.toHaveBeenCalled();
    expect(
      screen.getByTestId('publish-email-code-error').textContent,
    ).toContain('That code didn’t work.');
  });
});
