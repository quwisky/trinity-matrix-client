import { Component, type Type } from '@angular/core';
import { TrnDialogRef } from '@trinity/components/overlay';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { describe, expect, it, vi } from 'vitest';
import { ChoiceSheetComponent, type Choice } from './choice-sheet.component';

@Component({ template: 'More about this setting' })
class FooterComponent {}

const CHOICES: readonly Choice[] = [
  {
    value: 'show',
    label: 'Show',
    description: 'Notifications show the message.',
    testId: 'text-show',
  },
  { value: 'hide', label: 'Hide', testId: 'text-hide' },
];

async function setup(
  options: {
    footer?: Type<unknown>;
    choices?: readonly Choice[];
    current?: string;
  } = {},
) {
  const close = vi.fn();
  await render(ChoiceSheetComponent, {
    inputs: {
      title: 'Notification text',
      choices: options.choices ?? CHOICES,
      current: options.current ?? 'show',
      ...(options.footer ? { footer: options.footer } : {}),
    },
    providers: [
      provideI18nTesting(['common', 'settings']),
      MockProvider(TrnDialogRef, { close, titleId: 'title' }),
    ],
  });
  return { close };
}

describe('ChoiceSheetComponent', () => {
  it('names each choice by its label and describes it', async () => {
    await setup();

    expect(screen.getByRole('heading')).toHaveTextContent('Notification text');
    const show = screen.getByRole('button', { name: 'Show' });
    expect(show).toBe(screen.getByTestId('text-show'));
    expect(show).toHaveAccessibleDescription('Notifications show the message.');
    expect(screen.getByRole('button', { name: 'Hide' })).not.toHaveAttribute(
      'aria-describedby',
    );
  });

  it('marks the current choice', async () => {
    await setup();

    const current = screen.getByTestId('text-show');
    expect(current).toHaveAttribute('aria-current', 'true');
    expect(current.querySelector('trn-icon')).not.toBeNull();
    const other = screen.getByTestId('text-hide');
    expect(other).not.toHaveAttribute('aria-current');
    expect(other.querySelector('trn-icon')).toBeNull();
  });

  it('draws the dot of a choice before its label', async () => {
    await setup({
      choices: [
        {
          value: 'away',
          label: 'Away',
          dotClass: 'bg-warning',
          testId: 'away',
        },
      ],
      current: 'online',
    });

    const dot = screen.getByTestId('away').querySelector('.bg-warning');
    expect(dot).toHaveAttribute('aria-hidden', 'true');
    expect(dot?.nextElementSibling).toHaveTextContent('Away');
  });

  it('closes with the pressed choice', async () => {
    const { close } = await setup();

    fireEvent.click(screen.getByTestId('text-hide'));

    expect(close).toHaveBeenCalledExactlyOnceWith('hide');
  });

  it('shows its footer below the choices', async () => {
    await setup({ footer: FooterComponent });

    expect(
      screen
        .getByTestId('text-hide')
        .compareDocumentPosition(screen.getByText('More about this setting')),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
});
