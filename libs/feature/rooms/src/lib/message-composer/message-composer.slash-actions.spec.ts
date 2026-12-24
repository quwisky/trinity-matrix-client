import {
  collectSends,
  enter,
  pickFiles,
  png,
  renderComposer,
  stagedFiles,
  stubObjectUrls,
  type,
} from './message-composer.spec-harness';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MockProvider } from 'ng-mocks';
import { type Observable, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { TrnToastService } from '@trinity/components/overlay';
import { RoomOwnProfileService } from '@trinity/data-access/room-administration';
import { FeatureFlagsService } from '@trinity/platform-native';

const TARGET = { accountId: '@me:hs', roomId: '!r:hs' };

async function build(
  options: {
    inputs?: Parameters<typeof renderComposer>[0];
    write?: () => Observable<void>;
    rich?: boolean;
  } = {},
) {
  const write = options.write ?? (() => of(undefined));
  const setOwnRoomProfile = vi.fn(write);
  const resetOwnRoomProfile = vi.fn(write);
  const rendered = await renderComposer({ ...TARGET, ...options.inputs }, [
    MockProvider(RoomOwnProfileService, {
      setOwnRoomProfile,
      resetOwnRoomProfile,
    }),
    ...(options.rich
      ? [
          {
            provide: FeatureFlagsService,
            useValue: { richTextComposer: signal(true) },
          },
        ]
      : []),
  ]);
  const cmp = rendered.fixture.componentInstance;
  const sent: string[] = [];
  cmp.submitText.subscribe((submit) => sent.push(submit.text));
  const toast = vi.spyOn(TestBed.inject(TrnToastService), 'show');
  return {
    ...rendered,
    cmp,
    sent,
    toast,
    setOwnRoomProfile,
    resetOwnRoomProfile,
  };
}

describe('MessageComposerComponent — commands that act on the room', () => {
  it('/myroomnick sets the name in this room and sends no message', async () => {
    const { fixture, cmp, sent, setOwnRoomProfile } = await build();

    type(fixture, '/myroomnick  Countess Ada ');
    cmp.onEnter(enter());

    expect(setOwnRoomProfile).toHaveBeenCalledWith(TARGET, {
      displayName: 'Countess Ada',
    });
    expect(sent).toEqual([]);
    expect(cmp.text()).toBe('');
  });

  it('/myroomnick with no name goes back to the account name, keeping the picture', async () => {
    const { fixture, cmp, sent, setOwnRoomProfile, resetOwnRoomProfile } =
      await build();

    type(fixture, '/myroomnick');
    cmp.submit();

    expect(resetOwnRoomProfile).toHaveBeenCalledWith(TARGET, 'name');
    expect(setOwnRoomProfile).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it('refuses a name longer than 256 characters and keeps it in the box', async () => {
    const { fixture, cmp, sent, toast, setOwnRoomProfile } = await build();
    const command = `/myroomnick ${'a'.repeat(257)}`;

    type(fixture, command);
    cmp.submit();

    expect(setOwnRoomProfile).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ variant: 'danger' }),
    );
    expect(sent).toEqual([]);
    expect(cmp.text()).toBe(command);
  });

  it('says so and keeps the command when the homeserver refuses the name', async () => {
    const { fixture, cmp, sent, toast } = await build({
      write: () => throwError(() => new Error('M_FORBIDDEN')),
    });

    type(fixture, '/myroomnick Ada');
    cmp.submit();

    expect(toast).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ variant: 'danger' }),
    );
    expect(sent).toEqual([]);
    expect(cmp.text()).toBe('/myroomnick Ada');
  });

  it('acts on the room a thread belongs to, not on its draft key', async () => {
    const { fixture, cmp, setOwnRoomProfile } = await build({
      inputs: { roomId: 'thread:$root', commandRoomId: '!r:hs' },
    });

    type(fixture, '/myroomnick Ada');
    cmp.submit();

    expect(setOwnRoomProfile).toHaveBeenCalledWith(TARGET, {
      displayName: 'Ada',
    });
  });

  it('/myroomavatar asks for the picture chooser and sends no message', async () => {
    const { fixture, cmp, sent } = await build();
    let opened = 0;
    cmp.openOwnRoomProfile.subscribe(() => opened++);

    type(fixture, '/myroomavatar');
    cmp.submit();

    expect(opened).toBe(1);
    expect(sent).toEqual([]);
    expect(cmp.text()).toBe('');
  });

  it('runs in a reply instead of posting the command, and leaves the reply open', async () => {
    const { fixture, cmp, sent, setOwnRoomProfile } = await build({
      inputs: { replyingTo: 'Bob' },
    });
    let cancelled = 0;
    cmp.cancelReply.subscribe(() => cancelled++);

    type(fixture, '/myroomnick Ada');
    cmp.submit();

    expect(setOwnRoomProfile).toHaveBeenCalledWith(TARGET, {
      displayName: 'Ada',
    });
    expect(sent).toEqual([]);
    expect(cancelled).toBe(0);
  });

  it('runs with files staged instead of sending it as their caption, and keeps the files', async () => {
    stubObjectUrls();
    const { fixture, cmp, sent, setOwnRoomProfile } = await build();
    const media = collectSends(cmp);
    pickFiles(cmp, [png('cat.png')]);
    fixture.detectChanges();

    type(fixture, '/myroomnick Ada');
    cmp.submit();

    expect(setOwnRoomProfile).toHaveBeenCalledWith(TARGET, {
      displayName: 'Ada',
    });
    expect(media).toEqual([]);
    expect(sent).toEqual([]);
    expect(stagedFiles(cmp).map((file) => file.name)).toEqual(['cat.png']);
  });

  it('stays text in an edit, which reads no command', async () => {
    const { fixture, cmp, sent, setOwnRoomProfile } = await build({
      inputs: { editing: true, editTargetId: '$e', draft: 'old' },
    });

    type(fixture, '/myroomnick Ada');
    cmp.submit();

    expect(setOwnRoomProfile).not.toHaveBeenCalled();
    expect(sent).toEqual(['/myroomnick Ada']);
  });

  it('makes a name typed over several lines one line', async () => {
    const { fixture, cmp, setOwnRoomProfile } = await build();

    type(fixture, '/myroomnick Ada\n\n  Lovelace\tKing');
    cmp.submit();

    expect(setOwnRoomProfile).toHaveBeenCalledWith(TARGET, {
      displayName: 'Ada Lovelace King',
    });
  });

  it('ends the typing notification when a command runs', async () => {
    const { fixture, cmp } = await build();
    const typing: boolean[] = [];
    cmp.typing.subscribe((isTyping) => typing.push(isTyping));

    type(fixture, '/myroomnick Ada');
    cmp.submit();

    expect(typing.at(-1)).toBe(false);
  });

  it('does not offer to send a command later', async () => {
    const { fixture, cmp, setOwnRoomProfile } = await build({
      inputs: { canSchedule: true },
    });
    let scheduled = 0;
    cmp.scheduleText.subscribe(() => scheduled++);

    type(fixture, '/myroomnick Ada');
    cmp.sendLater();

    expect(scheduled).toBe(0);
    expect(setOwnRoomProfile).not.toHaveBeenCalled();
    expect(cmp.text()).toBe('/myroomnick Ada');
  });

  it('runs from the experimental rich-text field with the name as typed', async () => {
    const { fixture, cmp, sent, setOwnRoomProfile } = await build({
      rich: true,
    });
    // The engine's readiness and the deferred editor each take a turn to land.
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    const field = (
      cmp as unknown as {
        field: { replaceRange(a: number, b: number, text: string): void };
      }
    ).field;

    expect(
      (fixture.nativeElement as HTMLElement).querySelector(
        '[data-testid=composer-rich-input]',
      ),
    ).not.toBeNull();

    field.replaceRange(0, 0, '/myroomnick Ada_B *x*');
    fixture.detectChanges();
    cmp.submit();

    expect(setOwnRoomProfile).toHaveBeenCalledWith(TARGET, {
      displayName: 'Ada_B *x*',
    });
    expect(sent).toEqual([]);
  });
});
