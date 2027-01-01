import { AvatarComponent } from '@trinity/components/generic-content';
import { type IdentityProfile } from '@trinity/data-access/identity';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { TIMERS_AND_DATE, fireEvent, render, screen } from '@trinity/testing';
import { By } from '@angular/platform-browser';
import { MockComponent } from 'ng-mocks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProfileCardComponent } from './profile-card.component';

const ALICE: IdentityProfile = {
  userId: '@alice:hs',
  displayName: 'Alice',
  avatarMxc: 'mxc://hs/alice',
};

async function renderCard(
  inputs: {
    profile?: IdentityProfile | null;
    status?: string;
    timeZone?: string | null;
    pictureAction?: 'uploading' | 'removing' | null;
  } = {},
) {
  const changePicture = vi.fn<(button: HTMLElement) => void>();
  const result = await render(ProfileCardComponent, {
    imports: [MockComponent(AvatarComponent)],
    providers: [provideI18nTesting(['common', 'settings'])],
    inputs: {
      userId: ALICE.userId,
      profile: ALICE,
      presence: 'unavailable',
      status: '',
      timeZone: null,
      pictureAction: null,
      ...inputs,
    },
    on: { changePicture },
  });
  return {
    ...result,
    changePicture,
    button: screen.getByTestId('profile-picture'),
    avatar: result.fixture.debugElement.query(By.directive(AvatarComponent))
      .componentInstance as AvatarComponent,
  };
}

describe('ProfileCardComponent', () => {
  afterEach(() => vi.useRealTimers());

  it('shows the name, or the user ID without a name', async () => {
    const { fixture } = await renderCard();
    const card = screen.getByRole('group', { name: 'How others see you' });

    expect(screen.getByTestId('profile-display-name')).toHaveTextContent(
      'Alice',
    );
    expect(card).toHaveTextContent('@alice:hs');

    fixture.componentRef.setInput('profile', { ...ALICE, displayName: '' });
    fixture.detectChanges();
    expect(screen.getByTestId('profile-display-name')).toHaveTextContent(
      '@alice:hs',
    );
    expect(card.textContent?.split('@alice:hs')).toHaveLength(2);
  });

  it('shows local time and status only when there are some', async () => {
    const { fixture } = await renderCard();
    expect(screen.queryByTestId('profile-local-time')).toBeNull();
    expect(screen.queryByTestId('profile-status')).toBeNull();

    fixture.componentRef.setInput('timeZone', 'Asia/Tokyo');
    fixture.componentRef.setInput('status', 'Back on Monday');
    fixture.detectChanges();
    expect(screen.getByTestId('profile-local-time')).toHaveTextContent('GMT+9');
    expect(screen.getByTestId('profile-status')).toHaveTextContent(
      'Back on Monday',
    );
  });

  it('says that the profile is loading, and shows nothing about it', async () => {
    const { fixture } = await renderCard({ profile: null });

    expect(screen.getByText('Loading profile…')).toBeInTheDocument();
    expect(
      screen.getByTestId('profile-display-name').parentElement,
    ).toHaveClass('invisible');

    fixture.componentRef.setInput('profile', ALICE);
    fixture.detectChanges();
    expect(screen.queryByText('Loading profile…')).toBeNull();
    expect(
      screen.getByTestId('profile-display-name').parentElement,
    ).not.toHaveClass('invisible');
  });

  it('moves the time on each minute', async () => {
    vi.useFakeTimers(TIMERS_AND_DATE);
    vi.setSystemTime(new Date('2026-01-15T01:05:20Z'));
    const { fixture } = await renderCard({ timeZone: 'Asia/Tokyo' });
    expect(screen.getByTestId('profile-local-time')).toHaveTextContent('10:05');

    vi.advanceTimersByTime(40_000);
    fixture.detectChanges();

    expect(screen.getByTestId('profile-local-time')).toHaveTextContent('10:06');
  });

  it('draws the published presence on the picture', async () => {
    const { avatar } = await renderCard();

    expect(avatar.presence()).toBe('unavailable');
    expect(avatar.mxc()).toBe('mxc://hs/alice');
    expect(avatar.exactSize()).toBe(80);
  });

  it('names the button after what it changes', async () => {
    const { fixture, button } = await renderCard();
    expect(button).toHaveAccessibleName('Change picture');

    fixture.componentRef.setInput('profile', { ...ALICE, avatarMxc: null });
    fixture.detectChanges();
    expect(button).toHaveAccessibleName('Add picture');
  });

  it('hands out the button that was pressed', async () => {
    const { button, changePicture } = await renderCard();

    fireEvent.click(button);

    expect(changePicture).toHaveBeenCalledExactlyOnceWith(button);
  });

  it.each([
    { inputs: { pictureAction: 'uploading' }, name: 'Uploading…' },
    { inputs: { pictureAction: 'removing' }, name: 'Removing…' },
    { inputs: { profile: null }, name: 'Change picture' },
  ] as const)(
    'keeps the button focused but inert with $inputs',
    async ({ inputs, name }) => {
      const { fixture, button, changePicture } = await renderCard();
      button.focus();

      for (const [input, value] of Object.entries(inputs)) {
        fixture.componentRef.setInput(input, value);
      }
      fixture.detectChanges();
      fireEvent.click(button);

      expect(button).toHaveAccessibleName(name);
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).toBeVisible();
      expect(button).toHaveFocus();
      expect(changePicture).not.toHaveBeenCalled();
    },
  );

  it('keeps the picture and its online dot outside the button', async () => {
    const { fixture, button } = await renderCard();
    const picture = fixture.debugElement.query(By.directive(AvatarComponent));

    expect(button).not.toContainElement(picture.nativeElement);
  });
});
