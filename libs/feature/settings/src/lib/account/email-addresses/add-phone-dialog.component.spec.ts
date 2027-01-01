import axe from 'axe-core';
import { Subject, of, type Observable } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { TrnDialogRef } from '@trinity/components/overlay';
import {
  ContactAddressesWorkflow,
  type ContactAddressAddResult,
  type ContactAddressStages,
  type PendingPhone,
  type PhoneCodeCheck,
  type PhoneCodeResult,
} from '@trinity/data-access/contact-addresses';
import { fireEvent, render, screen } from '@trinity/testing';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { AddPhoneDialogComponent } from './add-phone-dialog.component';
import { CALLING_CODES } from './calling-codes';

const ALICE = '@alice:example.org';
const PENDING: PendingPhone = {
  accountId: ALICE,
  country: 'US',
  number: '202 555 0123',
  formatted: '+1 202-555-0123',
  submitUrl: 'https://hs/submit',
  sid: 's',
  clientSecret: 'c',
  sendAttempt: 1,
};
const SENT: PhoneCodeResult = { kind: 'sent', pending: PENDING };

async function setup() {
  const confirmed = new Subject<ContactAddressAddResult<PendingPhone>>();
  let stages: ContactAddressStages | null = null;
  const workflow = {
    sendCode: vi.fn((): Observable<PhoneCodeResult> => of(SENT)),
    resendCode: vi.fn((): Observable<PhoneCodeResult> => of(SENT)),
    submitCode: vi.fn((): Observable<PhoneCodeCheck> =>
      of({ kind: 'verified' }),
    ),
    add: vi.fn((_pending: PendingPhone, given: ContactAddressStages) => {
      stages = given;
      return confirmed;
    }),
  };
  const close = vi.fn();
  const rendered = await render(AddPhoneDialogComponent, {
    inputs: { accountId: ALICE },
    providers: [
      provideI18nTesting(['common', 'settings']),
      { provide: ContactAddressesWorkflow, useValue: workflow },
      { provide: TrnDialogRef, useValue: { close, titleId: 't' } },
    ],
  });
  const settle = async () => {
    await rendered.fixture.whenStable();
    rendered.fixture.detectChanges();
  };
  return {
    ...rendered,
    workflow,
    close,
    confirmed,
    stages: () => stages!,
    settle,
  };
}

type Test = Awaited<ReturnType<typeof setup>>;

async function sendCode(test: Test, value = '202 555 0123') {
  fireEvent.input(screen.getByTestId('add-phone-input'), { target: { value } });
  fireEvent.click(screen.getByTestId('add-phone-submit'));
  await test.settle();
}

async function enterCode(test: Test, value = '1234') {
  fireEvent.input(screen.getByTestId('add-phone-code'), { target: { value } });
  fireEvent.click(screen.getByTestId('add-phone-continue'));
  await test.settle();
}

describe('CALLING_CODES', () => {
  it('lists ISO country codes with numeric calling codes', () => {
    for (const [country, calling] of Object.entries(CALLING_CODES)) {
      expect(country).toMatch(/^[A-Z]{2}$/);
      expect(calling).toMatch(/^[1-9]\d{0,2}$/);
    }
    expect(CALLING_CODES['HU']).toBe('36');
    expect(CALLING_CODES['GB']).toBe('44');
  });
});

describe('AddPhoneDialogComponent', () => {
  it('sends the number with the chosen country and shows the code step', async () => {
    const test = await setup();
    expect(screen.getByTestId('add-phone-country').textContent).toContain(
      'United States (+1)',
    );

    await sendCode(test);

    expect(test.workflow.sendCode).toHaveBeenCalledWith(
      ALICE,
      'US',
      '202 555 0123',
    );
    expect(
      screen.getByRole('heading', { name: 'Enter the code' }),
    ).toBeTruthy();
    expect(screen.getByTestId('add-phone-sent').textContent).toContain(
      'We texted a code to +1 202-555-0123. Enter it, then select Continue.',
    );
    const results = await axe.run(test.container, {
      rules: {
        'color-contrast': { enabled: false },
        region: { enabled: false },
      },
    });
    expect(results.violations.map((v) => v.id)).toEqual([]);
  });

  it('rejects something that is not a number without calling the server', async () => {
    const test = await setup();

    await sendCode(test, 'call me');

    expect(test.workflow.sendCode).not.toHaveBeenCalled();
    expect(screen.getByTestId('add-phone-error').textContent).toContain(
      'Enter a valid phone number.',
    );
  });

  it.each([
    ['in-use', 'That number is already used by another account.'],
    ['cannot-send', 'example.org doesn’t allow that phone number.'],
    [
      'not-supported',
      'example.org can’t verify phone numbers, so you can’t add one here.',
    ],
    [
      'cannot-confirm',
      'Trinity Chat can’t confirm this number with example.org. If you get a text, ignore it, and add the number from another Matrix app.',
    ],
  ] as const)(
    'explains a %s refusal next to the field',
    async (reason, copy) => {
      const test = await setup();
      test.workflow.sendCode.mockReturnValueOnce(
        of({ kind: 'refused', reason }),
      );

      await sendCode(test);

      expect(screen.getByTestId('add-phone-error').textContent).toContain(copy);
    },
  );

  it('asks for the code before it calls the server', async () => {
    const test = await setup();
    await sendCode(test);

    await enterCode(test, ' ');

    expect(test.workflow.submitCode).not.toHaveBeenCalled();
    expect(screen.getByTestId('add-phone-code-error').textContent).toContain(
      'Enter the code from the text message.',
    );
  });

  it('stays on the code step when the code is wrong', async () => {
    const test = await setup();
    test.workflow.submitCode.mockReturnValueOnce(
      of({ kind: 'refused', reason: 'wrong-code' }),
    );
    await sendCode(test);

    await enterCode(test, '0000');

    expect(test.workflow.submitCode).toHaveBeenCalledWith(PENDING, '0000');
    expect(test.workflow.add).not.toHaveBeenCalled();
    expect(screen.getByTestId('add-phone-code-error').textContent).toContain(
      'That code didn’t work. Check it, or select Resend for a new one.',
    );
  });

  it('adds the number once the code is accepted and closes with it', async () => {
    const test = await setup();
    await sendCode(test);

    await enterCode(test);
    test.confirmed.next({ kind: 'added' });

    expect(test.workflow.add).toHaveBeenCalledWith(PENDING, expect.anything());
    expect(test.close).toHaveBeenCalledWith({
      kind: 'added',
      number: '+1 202-555-0123',
    });
  });

  it('does not submit an accepted code again after re-authentication is backed out of', async () => {
    const test = await setup();
    await sendCode(test);
    await enterCode(test);
    void test.stages().password({ rejected: false });
    await test.settle();
    expect(screen.getByTestId('add-phone-password')).toBeTruthy();

    fireEvent.click(screen.getByTestId('add-phone-back'));
    test.confirmed.next({ kind: 'refused', reason: 'cancelled' });
    await test.settle();
    await enterCode(test);

    expect(test.workflow.submitCode).toHaveBeenCalledTimes(1);
    expect(test.workflow.add).toHaveBeenCalledTimes(2);
  });

  it('resends the code and says so', async () => {
    const test = await setup();
    await sendCode(test);

    fireEvent.click(screen.getByTestId('add-phone-resend'));
    await test.settle();

    expect(test.workflow.resendCode).toHaveBeenCalledWith(PENDING);
    expect(screen.getByTestId('add-phone-resent').textContent).toContain(
      'We texted a new code.',
    );
  });

  it('stops with the reason when the server needs a step Trinity cannot do', async () => {
    const test = await setup();
    await sendCode(test);

    await enterCode(test);
    test.confirmed.next({ kind: 'refused', reason: 'no-usable-stage' });
    await test.settle();

    expect(screen.getByTestId('add-phone-stopped').textContent).toContain(
      'The number wasn’t added.',
    );
  });
});
