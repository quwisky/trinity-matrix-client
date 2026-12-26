import { linkedSignal, signal, type Signal } from '@angular/core';
import {
  WORKSPACE_SYSTEM_STATUS,
  WorkspaceApplicationSurfaceService,
  type AttentionItem,
  type WorkspaceApplicationSurfaceRequest,
} from '@trinity/application/workspace';
import { TrustService } from '@trinity/data-access/trust';
import { fireEvent, render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AttentionActionsService } from './attention-actions.service';
import { EncryptionCardComponent } from './encryption-card.component';

const attention = signal<readonly AttentionItem[]>([]);
const dismissEncryption = vi.fn();
const open = vi.fn((request: WorkspaceApplicationSurfaceRequest) =>
  of({ kind: 'presented' as const, surface: request.surface }),
);
const pressed = signal(false);
/** Holds its last value while {@link pressed}, as the runtime's settle does. */
const settleWhilePressed = <T>(want: Signal<T>): Signal<T> =>
  linkedSignal<{ value: T; pressed: boolean }, T>({
    source: () => ({ value: want(), pressed: pressed() }),
    computation: (source, previous) =>
      source.pressed && previous ? previous.value : source.value,
  });
let settleBanner: <T>(want: Signal<T>) => Signal<T>;

function renderCard() {
  return render(EncryptionCardComponent, {
    providers: [
      AttentionActionsService,
      MockProvider(TrustService, {
        activeAccountId: signal<string | null>('@me:hs').asReadonly(),
      }),
      MockProvider(WorkspaceApplicationSurfaceService, { open }),
      {
        provide: WORKSPACE_SYSTEM_STATUS,
        useValue: {
          attention,
          dismissEncryption,
          settleBanner: <T>(want: Signal<T>) => settleBanner(want),
        },
      },
    ],
  });
}

function prompt(
  kind: Extract<AttentionItem, { kind: 'encryption' }>['prompt'],
  forecast = false,
): void {
  attention.set([{ kind: 'encryption', prompt: kind, forecast }]);
}

const card = (container: Element) =>
  container.querySelector('[data-testid="encryption-card"]');

beforeEach(() => {
  attention.set([]);
  pressed.set(false);
  settleBanner = settleWhilePressed;
  open.mockClear();
  dismissEncryption.mockClear();
});

describe('EncryptionCardComponent', () => {
  it('shows nothing without an encryption prompt', async () => {
    attention.set([{ kind: 'sign-in-again', accountId: '@me:hs' }]);
    const { container } = await renderCard();
    expect(card(container)).toBeNull();
  });

  it('holds its place hidden for a forecast', async () => {
    prompt('needs-recovery', true);
    const { container } = await renderCard();

    const frame = card(container)!;
    expect(frame).not.toBeNull();
    expect(frame.hasAttribute('data-forecast')).toBe(true);
    expect(frame.getAttribute('aria-hidden')).toBe('true');
    expect(frame.hasAttribute('inert')).toBe(true);
    expect(frame.textContent).toContain('Unlock your encrypted messages');
    expect(
      screen.queryByRole('button', { name: 'Use recovery key' }),
    ).toBeNull();
  });

  it('reveals in place when confirmed', async () => {
    prompt('needs-recovery', true);
    const { container, fixture } = await renderCard();
    const before = container.querySelector('trn-attention-card');

    prompt('needs-recovery');
    fixture.detectChanges();

    const frame = card(container)!;
    expect(container.querySelector('trn-attention-card')).toBe(before);
    expect(frame.hasAttribute('data-forecast')).toBe(false);
    expect(frame.hasAttribute('aria-hidden')).toBe(false);
    expect(frame.hasAttribute('inert')).toBe(false);
    expect(
      screen.getByRole('button', { name: 'Use recovery key' }),
    ).toBeTruthy();
  });

  it('offers only the primary action', async () => {
    prompt('needs-recovery');
    await renderCard();
    expect(
      screen.queryByRole('button', { name: 'Verify with another device' }),
    ).toBeNull();
  });

  it('primary action runs the encryption flow', async () => {
    prompt('needs-setup');
    await renderCard();

    fireEvent.click(screen.getByRole('button', { name: 'Set up' }));

    expect(open).toHaveBeenCalledExactlyOnceWith({
      surface: { kind: 'trust', flow: 'setup' },
      context: { accountId: '@me:hs' },
    });
  });

  it('× dismisses the prompt kind', async () => {
    prompt('needs-setup');
    await renderCard();

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Dismiss: Encryption isn’t set up',
      }),
    );

    expect(dismissEncryption).toHaveBeenCalledExactlyOnceWith('needs-setup');
    expect(open).not.toHaveBeenCalled();
  });

  it('waits to appear while the page holds it back', async () => {
    settleBanner = <T>() => signal(null as T);
    prompt('needs-setup');
    const { container } = await renderCard();
    expect(card(container)).toBeNull();
  });

  it('keeps a prompt that goes while pressed as a hidden placeholder', async () => {
    prompt('needs-setup');
    const { container, fixture } = await renderCard();
    pressed.set(true);
    fixture.detectChanges();

    attention.set([]);
    fixture.detectChanges();
    const frame = card(container)!;
    expect(frame.textContent).toContain('Encryption isn’t set up');
    expect(frame.hasAttribute('inert')).toBe(true);

    pressed.set(false);
    fixture.detectChanges();
    expect(card(container)).toBeNull();
  });

  it('keeps its kind and action while pressed; applies on release', async () => {
    prompt('needs-setup');
    const { container, fixture } = await renderCard();
    pressed.set(true);
    fixture.detectChanges();

    prompt('needs-recovery');
    fixture.detectChanges();
    const frame = card(container)!;
    expect(frame.textContent).toContain('Encryption isn’t set up');
    expect(
      [...frame.querySelectorAll('button')].map((b) => b.textContent?.trim()),
    ).toContain('Set up');
    // The held kind is stale, so it is out of reach until the release.
    expect(frame.hasAttribute('inert')).toBe(true);

    pressed.set(false);
    fixture.detectChanges();
    expect(card(container)!.textContent).toContain(
      'Unlock your encrypted messages',
    );
    expect(card(container)!.hasAttribute('inert')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Use recovery key' }));
    expect(open).toHaveBeenCalledExactlyOnceWith({
      surface: { kind: 'trust', flow: 'unlock' },
      context: { accountId: '@me:hs' },
    });
  });

  it('reveals a forecast confirmed during a press on the release', async () => {
    prompt('needs-setup', true);
    const { container, fixture } = await renderCard();
    pressed.set(true);
    fixture.detectChanges();

    prompt('needs-setup');
    fixture.detectChanges();
    expect(card(container)!.hasAttribute('inert')).toBe(true);

    pressed.set(false);
    fixture.detectChanges();
    expect(card(container)!.hasAttribute('inert')).toBe(false);
  });

  it('× dismisses the kind on screen while pressed', async () => {
    prompt('needs-setup');
    const { fixture } = await renderCard();
    pressed.set(true);
    fixture.detectChanges();
    prompt('needs-recovery');
    fixture.detectChanges();

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Dismiss: Encryption isn’t set up',
        hidden: true,
      }),
    );

    expect(dismissEncryption).toHaveBeenCalledExactlyOnceWith('needs-setup');
  });
});
