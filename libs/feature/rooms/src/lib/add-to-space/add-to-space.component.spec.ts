import { render, screen, within } from '@trinity/testing';
import { TrnDialogRef, TrnToastService } from '@trinity/components/overlay';
import {
  SpaceContentsService,
  type SpaceContentsSnapshot,
} from '@trinity/data-access/room-library';
import { KeyedError } from '@trinity/util/matrix';
import { MockProvider } from 'ng-mocks';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { describe, expect, it, type Mock, vi } from 'vitest';
import { AddToSpaceComponent } from './add-to-space.component';

interface RoomFixture {
  readonly id: string;
  readonly name: string;
  readonly initial: string;
  readonly avatarMxc: null;
  readonly directUserId?: string;
}

function room(id: string, name: string, directUserId?: string): RoomFixture {
  return {
    id,
    name,
    initial: name[0],
    avatarMxc: null,
    ...(directUserId ? { directUserId } : {}),
  };
}

function space(id: string, name: string): RoomFixture {
  return { id, name, initial: name[0], avatarMxc: null };
}

async function build(
  opts: {
    rooms?: ReturnType<typeof room>[];
    spaces?: ReturnType<typeof space>[];
    existing?: string[];
  } = {},
  over: { addExistingRoom?: Mock; presentation?: 'sheet' } = {},
) {
  const addExistingRoom = over.addExistingRoom ?? vi.fn(() => of(undefined));
  const close = vi.fn();
  const toastShow = vi.fn();
  const existing = new Set(opts.existing ?? []);
  const candidates = [
    ...(opts.rooms ?? []).map((candidate) => ({
      ...candidate,
      kind: 'room' as const,
      joined: true,
      via: [],
      suggested: false,
      order: '',
      direct: Boolean((candidate as { directUserId?: string }).directUserId),
    })),
    ...(opts.spaces ?? []).map((candidate) => ({
      ...candidate,
      kind: 'space' as const,
      joined: true,
      via: [],
      suggested: false,
      order: '',
      direct: false,
    })),
  ].filter(({ id }) => id !== '!s:hs' && !existing.has(id));
  const states = new BehaviorSubject<SpaceContentsSnapshot>({
    target: { accountId: '@me:hs', spaceId: '!s:hs' },
    availability: 'available',
    items: [],
    curationLinks: [],
    candidates,
    canManage: true,
    hierarchyError: null,
  });
  const { fixture, container } = await render(AddToSpaceComponent, {
    inputs: {
      accountId: '@me:hs',
      spaceId: '!s:hs',
      spaceName: 'Design',
    },
    providers: [
      MockProvider(SpaceContentsService, {
        observe: () => states.asObservable(),
        link: (_target, childId) => addExistingRoom('@me:hs', '!s:hs', childId),
      }),
      MockProvider(TrnDialogRef, { close, presentation: over.presentation }),
      MockProvider(TrnToastService, { show: toastShow }),
    ],
  });
  return {
    cmp: fixture.componentInstance,
    fixture,
    container,
    states,
    addExistingRoom,
    close,
    toastShow,
  };
}

describe('AddToSpaceComponent', () => {
  it('words a failed hierarchy read through its key', async () => {
    const { fixture, container, states } = await build();

    states.next({
      ...states.value,
      hierarchyError: new KeyedError(
        'log text',
        'roomSettings.contents.repeatedPageToken',
      ),
    });
    await fixture.whenStable();

    expect(container.textContent).toContain(
      'The Space hierarchy returned a repeated page token.',
    );
  });

  it('shows its title in the shared dialog shell', async () => {
    await build();

    expect(
      within(screen.getByTestId('dialog-surface')).getByRole('heading', {
        level: 2,
        name: 'Add rooms to Design',
      }),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('dialog-footer')).getByTestId(
        'add-to-space-add',
      ),
    ).toBeTruthy();
  });

  it('shows one Cancel in a sheet, the shell Cancel block, which closes', async () => {
    const { close } = await build({}, { presentation: 'sheet' });

    const cancels = screen.getAllByRole('button', { name: 'Cancel' });
    expect(cancels).toHaveLength(1);
    expect(cancels[0].getAttribute('data-testid')).toBe('dialog-close');
    expect(screen.getByTestId('add-to-space-cancel').hidden).toBe(true);
    cancels[0].click();
    expect(close).toHaveBeenCalledOnce();
  });

  it.each([
    ['account-unavailable', 'This account is no longer available.'],
    ['space-unavailable', 'This space is no longer joined for this account.'],
  ] as const)('explains a target that is %s', async (availability, text) => {
    const { container, states, fixture } = await build();

    states.next({ ...states.value, availability, candidates: [] });
    fixture.detectChanges();

    expect(container.textContent).toContain(text);
  });

  it('offers the rooms the user is in', async () => {
    const { cmp } = await build({
      rooms: [room('!a:hs', 'Alpha'), room('!b:hs', 'Bravo')],
    });

    expect(cmp.candidates().map((c) => c.id)).toEqual(['!a:hs', '!b:hs']);
  });

  it('hides rooms already in the space', async () => {
    // The whole point of the dialog is what is NOT yet here; listing a current child
    // invites a write that would reset its curation.
    const { cmp } = await build({
      rooms: [room('!a:hs', 'Alpha'), room('!b:hs', 'Bravo')],
      existing: ['!a:hs'],
    });

    expect(cmp.candidates().map((c) => c.id)).toEqual(['!b:hs']);
  });

  it('drops a room from the list as soon as its link echoes back', async () => {
    // The dialog's docblock promises a room added here disappears "as soon as the write
    // echoes back, without a round trip". That is only true if the candidate list depends
    // on the links REACTIVELY — a plain snapshot read looks identical until sync moves
    // something else. Driving the projection is the only way to tell the two apart.
    const { cmp, states } = await build({
      rooms: [room('!a:hs', 'Alpha'), room('!b:hs', 'Bravo')],
    });
    expect(cmp.candidates().map((c) => c.id)).toEqual(['!a:hs', '!b:hs']);

    states.next({
      ...states.value,
      candidates: states.value.candidates.filter(({ id }) => id !== '!a:hs'),
    });

    expect(cmp.candidates().map((c) => c.id)).toEqual(['!b:hs']);
  });

  it('offers other spaces, so an existing space can be nested', async () => {
    const { cmp } = await build({
      rooms: [room('!a:hs', 'Alpha')],
      spaces: [space('!sub:hs', 'Subspace')],
    });

    const nested = cmp.candidates().find((c) => c.id === '!sub:hs');
    expect(nested?.isSpace).toBe(true);
  });

  it('keeps DMs circular while rooms and spaces are place-shaped', async () => {
    const { cmp, container } = await build({
      rooms: [
        room('!dm:hs', 'Alice', '@alice:hs'),
        room('!room:hs', 'General'),
      ],
      spaces: [space('!sub:hs', 'Workspace')],
    });

    expect(
      new Map(
        cmp.candidates().map((candidate) => [candidate.name, candidate.shape]),
      ),
    ).toEqual(
      new Map([
        ['Alice', 'person'],
        ['General', 'place'],
        ['Workspace', 'place'],
      ]),
    );
    expect(
      [...container.querySelectorAll('trn-avatar')].map((avatar) =>
        avatar.getAttribute('data-shape'),
      ),
    ).toEqual(['person', 'place', 'place']);
  });

  it('never offers the space to itself', async () => {
    // A space containing itself is a link the server would accept and no client could
    // render sensibly.
    const { cmp } = await build({
      spaces: [space('!s:hs', 'Design'), space('!other:hs', 'Other')],
    });

    expect(cmp.candidates().map((c) => c.id)).toEqual(['!other:hs']);
  });

  it('filters the list by the search term', async () => {
    const { cmp } = await build({
      rooms: [room('!a:hs', 'Design chat'), room('!b:hs', 'Random')],
    });

    cmp.search.query().value.set('design');

    expect(cmp.visible().map((c) => c.id)).toEqual(['!a:hs']);
  });

  it('adds only the rooms that were ticked', async () => {
    const { cmp, addExistingRoom, close } = await build({
      rooms: [room('!a:hs', 'Alpha'), room('!b:hs', 'Bravo')],
    });
    cmp.toggle('!b:hs', true);

    cmp.add();

    expect(addExistingRoom).toHaveBeenCalledTimes(1);
    expect(addExistingRoom).toHaveBeenCalledWith('@me:hs', '!s:hs', '!b:hs');
    expect(close).toHaveBeenCalledWith(true);
  });

  it('adds several rooms in one go', async () => {
    const { cmp, addExistingRoom } = await build({
      rooms: [room('!a:hs', 'Alpha'), room('!b:hs', 'Bravo')],
    });
    cmp.toggle('!a:hs', true);
    cmp.toggle('!b:hs', true);

    cmp.add();

    expect(addExistingRoom).toHaveBeenCalledTimes(2);
  });

  it('unticking removes a room from the batch', async () => {
    const { cmp, addExistingRoom, close } = await build({
      rooms: [room('!a:hs', 'Alpha')],
    });
    cmp.toggle('!a:hs', true);
    cmp.toggle('!a:hs', false);

    cmp.add();

    expect(addExistingRoom).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledWith(false);
  });

  it('names the rooms that failed without claiming they were added', async () => {
    // Each link is its own state event, so a partial failure is normal — and saying
    // "added" for a room that was rejected is the one thing this must not do.
    const { cmp, close, toastShow } = await build(
      { rooms: [room('!a:hs', 'Alpha')] },
      {
        addExistingRoom: vi.fn(() => throwError(() => new Error('forbidden'))),
      },
    );
    cmp.toggle('!a:hs', true);

    cmp.add();

    expect(close).not.toHaveBeenCalled();
    expect(cmp.adding()).toBe(false);
    expect(toastShow).toHaveBeenCalledWith(
      expect.stringContaining('Alpha'),
      expect.objectContaining({ variant: 'danger' }),
    );
  });

  it('closes without writing on cancel', async () => {
    const { cmp, addExistingRoom, close } = await build({
      rooms: [room('!a:hs', 'Alpha')],
    });

    cmp.close();

    expect(addExistingRoom).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledWith(false);
  });
});
