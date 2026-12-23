import { TestBed } from '@angular/core/testing';
import { TrnToastService } from '@trinity/components/overlay';
import {
  GuestAccess,
  HistoryVisibility,
  JoinRule,
  RoomServerAclService,
  RoomSettingsService,
  serverAclRefusal,
  type ActionAvailability,
  type CurrentRoomServerAcl,
  type RoomServerAcl,
  type RoomSettingsSnapshot,
  type ServerAclRefusal,
} from '@trinity/data-access/room-administration';
import { render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { BehaviorSubject, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { RoomSettingsAccessComponent } from './room-settings-access.component';
import { deniedRoomSettings } from './room-settings-draft.models';
import { RoomSettingsDraftService } from './room-settings-draft.service';
import { RoomSettingsServerAclDraftService } from './room-settings-server-acl-draft.service';

const TARGET = {
  accountId: '@me:hs.example',
  roomId: '!room:hs.example',
} as const;
const ALLOWED: ActionAvailability = { available: true, reasonKey: null };
const DENIED: ActionAvailability = {
  available: false,
  reasonKey: 'roomPermission.serverAcl',
};
const DENIED_TEXT =
  'Your role cannot change which servers can take part in this room.';
const OWN_SERVER_TEXT =
  'This would block your own server, and you could not undo it. Change the lists so that your server can still take part.';

function snapshotWith(
  serverAcl: Partial<CurrentRoomServerAcl> = {},
  permission: ActionAvailability = ALLOWED,
): RoomSettingsSnapshot {
  return {
    target: TARGET,
    availability: 'available',
    openingAccountActive: true,
    identity: { name: 'Room', topic: '', avatarMxc: null },
    access: {
      joinRule: JoinRule.Invite,
      historyVisibility: HistoryVisibility.Shared,
      guestAccess: GuestAccess.Forbidden,
      allowedSpaceIds: [],
    },
    ownProfile: { displayName: '', avatarMxc: null, differsFromAccount: null },
    serverAcl: {
      allow: ['*'],
      deny: [],
      allowIpLiterals: true,
      truncated: false,
      ...serverAcl,
    },
    permissions: {
      ...deniedRoomSettings('roomPermission.unavailable'),
      serverAcl: permission,
    },
    encrypted: false,
    supportsRestricted: true,
    supportsKnock: false,
    supportsKnockRestricted: false,
    advanced: {
      roomId: TARGET.roomId,
      version: '10',
      createdBy: [],
      createdAt: null,
      encrypted: false,
      encryption: null,
      federated: true,
      predecessor: null,
      successor: null,
    },
    bridges: { listed: [], unlistedCount: 0 },
  };
}

async function build(
  options: {
    initial?: RoomSettingsSnapshot;
    refusal?: (acl: RoomServerAcl) => ServerAclRefusal | null;
    affected?: (acl: RoomServerAcl) => string[];
  } = {},
) {
  const snapshots = new BehaviorSubject(options.initial ?? snapshotWith());
  const setServerAcl = vi.fn(() => of(undefined));
  const { fixture } = await render(RoomSettingsAccessComponent, {
    providers: [
      RoomSettingsServerAclDraftService,
      RoomSettingsDraftService,
      MockProvider(RoomSettingsService, {
        snapshot: () => snapshots.value,
        observe: () => snapshots.asObservable(),
      }),
      MockProvider(RoomServerAclService, {
        setServerAcl,
        refusal: (_target, acl) =>
          options.refusal?.(acl) ?? serverAclRefusal(acl, 'hs.example'),
        memberServersNewlyDenied: (_target, acl) =>
          options.affected?.(acl) ?? [],
      }),
      MockProvider(TrnToastService, { show: vi.fn() }),
    ],
  });
  const draft = TestBed.inject(RoomSettingsDraftService);
  draft.start(TARGET, []);
  await fixture.whenStable();

  const type = async (label: string, value: string): Promise<void> => {
    const input = screen.getByLabelText<HTMLInputElement>(label);
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
  };
  const block = async (server: string): Promise<void> => {
    await type('Server to block', server);
    screen.getByTestId('room-server-acl-deny-add').click();
    await fixture.whenStable();
  };
  const emit = async (next: RoomSettingsSnapshot): Promise<void> => {
    snapshots.next(next);
    await fixture.whenStable();
  };
  const entries = (list: 'deny' | 'allow'): (string | undefined)[] =>
    screen
      .queryAllByTestId(`room-server-acl-${list}-entry`)
      .map((entry) => entry.querySelector('code')?.textContent?.trim());
  return { fixture, draft, setServerAcl, type, block, emit, entries };
}

describe('RoomSettingsServerAclComponent', () => {
  it('shows an empty blocked list and what blocking does', async () => {
    const { draft } = await build();

    expect(screen.getByTestId('room-server-acl-deny-empty')).toHaveTextContent(
      'No servers are blocked.',
    );
    expect(screen.getByTestId('room-server-acl')).toHaveTextContent(
      'it keeps the messages it has already received',
    );
    expect(draft.accessDirty()).toBe(false);
  });

  it('adds a blocked server to the draft and saves it with the section', async () => {
    const { draft, block, entries, setServerAcl, fixture } = await build();

    await block('evil.example');

    expect(entries('deny')).toEqual(['evil.example']);
    expect(screen.getByLabelText('Server to block')).toHaveValue('');
    expect(setServerAcl).not.toHaveBeenCalled();
    expect(draft.accessDirty()).toBe(true);

    screen.getByTestId('room-settings-save').click();
    await fixture.whenStable();

    expect(setServerAcl).toHaveBeenCalledWith(TARGET, {
      allow: ['*'],
      deny: ['evil.example'],
      allowIpLiterals: true,
      truncated: false,
    });
    expect(draft.accessDirty()).toBe(false);
    expect(draft.accessFeedback()?.message).toBe('Server access saved.');
  });

  it('adds on Enter without saving the section', async () => {
    const { type, entries, setServerAcl, fixture } = await build();
    await type('Server to block', 'evil.example');

    const enter = new KeyboardEvent('keydown', {
      key: 'Enter',
      cancelable: true,
      bubbles: true,
    });
    screen.getByLabelText('Server to block').dispatchEvent(enter);
    await fixture.whenStable();

    expect(enter.defaultPrevented).toBe(true);
    expect(entries('deny')).toEqual(['evil.example']);
    expect(setServerAcl).not.toHaveBeenCalled();
  });

  it('removes a blocked server', async () => {
    const { draft, entries, fixture } = await build({
      initial: snapshotWith({ deny: ['evil.example', 'worse.example'] }),
    });

    screen.getByRole('button', { name: 'Remove evil.example' }).click();
    await fixture.whenStable();

    expect(entries('deny')).toEqual(['worse.example']);
    expect(draft.accessDirty()).toBe(true);
  });

  it('trims a pasted entry before adding it', async () => {
    const { block, entries } = await build();

    await block(' evil.example ');

    expect(entries('deny')).toEqual(['evil.example']);
  });

  it('rejects an entry with a space inside instead of repairing it', async () => {
    const { block, entries, draft } = await build();

    await block('evil example');

    expect(entries('deny')).toEqual([]);
    expect(screen.getByTestId('room-server-acl-deny-error')).toHaveTextContent(
      'Enter a server name without spaces or a port',
    );
    expect(
      screen.getByLabelText('Server to block'),
    ).toHaveAccessibleDescription(/Enter a server name/);
    expect(draft.accessDirty()).toBe(false);
  });

  it('rejects an entry that is already in the list', async () => {
    const { block, entries } = await build({
      initial: snapshotWith({ deny: ['evil.example'] }),
    });

    await block('evil.example');

    expect(entries('deny')).toEqual(['evil.example']);
    expect(screen.getByTestId('room-server-acl-deny-error')).toHaveTextContent(
      'This server is already in the list.',
    );
  });

  it('edits the allowed servers and the IP-address option', async () => {
    const { draft, type, entries, fixture } = await build();

    await type('Server to allow', 'good.example');
    screen.getByTestId('room-server-acl-allow-add').click();
    await fixture.whenStable();
    screen
      .getByRole('checkbox', { name: 'Allow servers named by an IP address' })
      .click();
    await fixture.whenStable();

    expect(entries('allow')).toEqual(['*', 'good.example']);
    expect(draft.serverAcl.draft().allowIpLiterals).toBe(false);
  });

  it('does not open a room that denies every server when something else is saved', async () => {
    const { draft, block, type, entries, setServerAcl, fixture } = await build({
      initial: snapshotWith({ allow: [] }),
    });
    expect(screen.getByTestId('room-server-acl-allow-empty')).toHaveTextContent(
      'No server can take part.',
    );

    await block('evil.example');

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Add at least one allowed server, or *.',
    );
    expect(screen.getByTestId('room-settings-save')).toBeDisabled();
    draft.saveAccess();
    expect(setServerAcl).not.toHaveBeenCalled();

    await type('Server to allow', 'hs.example');
    screen.getByRole('button', { name: 'Add allowed server' }).click();
    await fixture.whenStable();
    screen.getByTestId('room-settings-save').click();
    await fixture.whenStable();

    expect(entries('allow')).toEqual(['hs.example']);
    expect(setServerAcl).toHaveBeenCalledWith(
      TARGET,
      expect.objectContaining({
        allow: ['hs.example'],
        deny: ['evil.example'],
      }),
    );
  });

  it('refuses to save an emptied allow list and never writes * for it', async () => {
    const { draft, entries, setServerAcl, fixture } = await build();

    screen.getByRole('button', { name: 'Remove *' }).click();
    await fixture.whenStable();

    expect(entries('allow')).toEqual([]);
    expect(draft.accessDirty()).toBe(true);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Add at least one allowed server, or *.',
    );
    draft.saveAccess();
    expect(setServerAcl).not.toHaveBeenCalled();
  });

  it('names the two lists and their Add buttons', async () => {
    await build({ initial: snapshotWith({ deny: ['evil.example'] }) });

    expect(
      screen.getByRole('list', { name: 'Blocked servers' }),
    ).toHaveTextContent('evil.example');
    expect(
      screen.getByRole('list', { name: 'Allowed servers' }),
    ).toHaveTextContent('*');
    expect(
      screen.getByRole('button', { name: 'Add blocked server' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Add allowed server' }),
    ).toBeInTheDocument();
  });

  it('names an invalid entry that is already in the room so it can be removed', async () => {
    const { block } = await build({
      initial: snapshotWith({ deny: ['old.example:8448'] }),
    });

    await block('evil.example');

    expect(screen.getByRole('alert')).toHaveTextContent(
      '“old.example:8448” is not a valid server name. Remove it before saving.',
    );
  });

  it('spells out invisible characters in an entry from the room', async () => {
    const { entries } = await build({
      initial: snapshotWith({ deny: ['evil\u200B.example'] }),
    });

    expect(entries('deny')).toEqual(['evil\\u{200B}.example']);
  });

  it('is read-only with the reason when the role may not change it', async () => {
    await build({
      initial: snapshotWith({ deny: ['evil.example'] }, DENIED),
    });

    expect(screen.getByTestId('room-server-acl-read-only')).toHaveTextContent(
      DENIED_TEXT,
    );
    expect(screen.getByText('evil.example')).toBeInTheDocument();
    expect(screen.queryByLabelText('Server to block')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
    const ipLiterals = screen.getByRole('checkbox', {
      name: 'Allow servers named by an IP address',
    });
    expect(ipLiterals).toBeDisabled();
    expect(ipLiterals).toHaveAccessibleDescription(DENIED_TEXT);
  });

  it('is read-only when the room has more entries than were read', async () => {
    await build({ initial: snapshotWith({ truncated: true }) });

    expect(screen.getByTestId('room-server-acl-read-only')).toHaveTextContent(
      "This room's server lists are too long to change here.",
    );
    expect(screen.queryByLabelText('Server to block')).toBeNull();
  });

  it('explains and blocks a save that would block the own server', async () => {
    const { draft, block, setServerAcl } = await build({
      refusal: (acl) =>
        acl.deny.includes('hs.example')
          ? { reason: 'own-server-denied', server: 'hs.example' }
          : null,
    });

    await block('hs.example');

    expect(screen.getByRole('alert')).toHaveTextContent(OWN_SERVER_TEXT);
    expect(screen.getByTestId('room-settings-save')).toBeDisabled();
    draft.saveAccess();
    expect(setServerAcl).not.toHaveBeenCalled();
  });

  it('asks again before shutting out servers that have members in the room', async () => {
    const { draft, block, setServerAcl, fixture } = await build({
      affected: (acl) => acl.deny.filter((entry) => entry === 'evil.example'),
    });

    await block('evil.example');

    expect(screen.getByTestId('room-server-acl-affected')).toHaveTextContent(
      'People from 1 server are in this room and would be shut out:',
    );
    expect(screen.getByTestId('room-settings-save')).toBeDisabled();
    draft.saveAccess();
    expect(setServerAcl).not.toHaveBeenCalled();

    screen
      .getByRole('checkbox', { name: 'Block these servers anyway' })
      .click();
    await fixture.whenStable();
    expect(screen.getByTestId('room-settings-save')).toBeEnabled();
    screen.getByTestId('room-settings-save').click();
    await fixture.whenStable();

    expect(setServerAcl).toHaveBeenCalledOnce();
  });

  it('asks for the confirmation again after the draft changes', async () => {
    const { draft, block, fixture } = await build({
      affected: (acl) => acl.deny.filter((entry) => entry === 'evil.example'),
    });
    await block('evil.example');
    screen
      .getByRole('checkbox', { name: 'Block these servers anyway' })
      .click();
    await fixture.whenStable();

    await block('worse.example');

    expect(draft.serverAcl.saveBlocked()).toBe(true);
    expect(
      screen.getByRole('checkbox', { name: 'Block these servers anyway' }),
    ).not.toBeChecked();
  });

  it('discards the draft with the section', async () => {
    const { draft, block, entries, fixture } = await build({
      initial: snapshotWith({ deny: ['old.example'] }),
    });
    await block('evil.example');

    draft.discardAccess();
    await fixture.whenStable();

    expect(entries('deny')).toEqual(['old.example']);
    expect(draft.accessDirty()).toBe(false);
  });

  it('keeps an entry someone else blocked while the draft was open', async () => {
    const { draft, block, entries, emit, setServerAcl } = await build();
    await block('a.example');

    await emit(snapshotWith({ deny: ['evil.example'] }));

    expect(entries('deny')).toEqual(['evil.example', 'a.example']);
    draft.saveAccess();
    expect(setServerAcl).toHaveBeenCalledWith(
      TARGET,
      expect.objectContaining({ deny: ['evil.example', 'a.example'] }),
    );
  });

  it('keeps a removal while taking entries someone else added', async () => {
    const { entries, emit, fixture } = await build({
      initial: snapshotWith({ deny: ['old.example', 'kept.example'] }),
    });
    screen.getByRole('button', { name: 'Remove old.example' }).click();
    await fixture.whenStable();

    await emit(
      snapshotWith({ deny: ['old.example', 'kept.example', 'evil.example'] }),
    );

    expect(entries('deny')).toEqual(['kept.example', 'evil.example']);
  });

  it('asks for the confirmation again when the room state changes under the draft', async () => {
    const { draft, block, emit, fixture } = await build({
      affected: (acl) => acl.deny.filter((entry) => entry === 'evil.example'),
    });
    await block('evil.example');
    screen
      .getByRole('checkbox', { name: 'Block these servers anyway' })
      .click();
    await fixture.whenStable();

    await emit(snapshotWith({ deny: ['other.example'] }));

    expect(draft.serverAcl.saveBlocked()).toBe(true);
  });

  it('asks again at Save when a member from another blocked server has joined since the confirmation', async () => {
    let memberServers = ['evil.example'];
    const { block, setServerAcl, fixture } = await build({
      affected: (acl) =>
        memberServers.filter((server) => acl.deny.includes(server)),
    });
    await block('evil.example');
    await block('worse.example');
    screen
      .getByRole('checkbox', { name: 'Block these servers anyway' })
      .click();
    await fixture.whenStable();

    memberServers = ['evil.example', 'worse.example'];
    screen.getByTestId('room-settings-save').click();
    await fixture.whenStable();

    expect(setServerAcl).not.toHaveBeenCalled();
    expect(screen.getByTestId('room-server-acl-affected')).toHaveTextContent(
      'worse.example',
    );
    expect(
      screen.getByRole('checkbox', { name: 'Block these servers anyway' }),
    ).not.toBeChecked();
  });

  it('follows the room state while the draft is untouched', async () => {
    const { draft, entries, emit } = await build();

    await emit(snapshotWith({ deny: ['other.example'] }));

    expect(entries('deny')).toEqual(['other.example']);
    expect(draft.accessDirty()).toBe(false);
  });

  it('keeps a draft unsaved when the permission is lost', async () => {
    const { draft, block, emit, setServerAcl } = await build();
    await block('evil.example');

    await emit(snapshotWith({}, DENIED));
    draft.saveAccess();

    expect(setServerAcl).not.toHaveBeenCalled();
    expect(draft.accessFeedback()?.message).toBe(
      'Server access could not be saved with your current permissions. Your edits are still here.',
    );
  });
});
