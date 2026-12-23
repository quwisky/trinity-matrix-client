import type { DestroyRef, WritableSignal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { TrnToastService } from '@trinity/components/overlay';
import { Observable, catchError, forkJoin, map, of } from 'rxjs';
import type { RoomsTranslate } from './rooms-translator';

/** One field's write, named so a failure can say which field it was. */
export interface FieldWrite {
  /** Names the field: a {@link FIELD_KEYS} id, or the text to show, e.g. a room's name. */
  field: string;
  op: Observable<void>;
}

/** Which fields survived the round trip and which didn't. */
export interface FieldWriteResult {
  saved: string[];
  failed: string[];
}

/**
 * Run each field's write independently and report the real outcome.
 *
 * Every field in a settings dialog is its own state event, so partial failure is normal (the name
 * can land while the topic is rejected). Each write carries its own `catchError`, so one rejection
 * cannot cancel siblings as a bare `forkJoin` would, and the caller gets both lists. Emits exactly
 * once, including for an empty list. Callers own the messaging, since wording differs per surface.
 */
export function saveFields(
  writes: readonly FieldWrite[],
): Observable<FieldWriteResult> {
  // `forkJoin([])` completes without emitting, which would leave a caller's `saving` flag stuck on.
  // "Nothing to write" is a real result.
  if (writes.length === 0) {
    return of({ saved: [], failed: [] });
  }
  return forkJoin(
    writes.map(({ field, op }) =>
      op.pipe(
        map(() => ({ field, ok: true })),
        catchError(() => of({ field, ok: false })),
      ),
    ),
  ).pipe(
    map((results) => ({
      saved: results.filter((r) => r.ok).map((r) => r.field),
      failed: results.filter((r) => !r.ok).map((r) => r.field),
    })),
  );
}

/** Outcome line shown beside a settings section: the saved result or why it was not. */
export interface SettingsFeedback {
  readonly tone: 'success' | 'danger';
  readonly message: string;
}

/** Message key of each field id a settings draft writes. */
const FIELD_KEYS: Readonly<Record<string, string>> = {
  name: 'roomSettings.fields.name',
  topic: 'roomSettings.fields.topic',
  'join rule': 'roomSettings.fields.joinRule',
  'history visibility': 'roomSettings.fields.historyVisibility',
  'guest access': 'roomSettings.fields.guestAccess',
  'server acl': 'roomSettings.fields.serverAcl',
  notifications: 'roomSettings.fields.notifications',
  favourite: 'roomSettings.fields.favourite',
  'low priority': 'roomSettings.fields.lowPriority',
};

/** The fields' names as the reader sees them. */
export function fieldNames(
  fields: readonly string[],
  translate: RoomsTranslate,
): string[] {
  return fields.map((field) =>
    field in FIELD_KEYS ? translate(FIELD_KEYS[field]) : field,
  );
}

/** Capitalised "a, b and c"; `whenEmpty` names the subject when nothing is listed. */
export function sentenceList(
  fields: readonly string[],
  whenEmpty: string,
  locales: readonly string[] | undefined,
): string {
  if (fields.length === 0) return whenEmpty;
  const sentence = new Intl.ListFormat(locales as string[] | undefined, {
    type: 'conjunction',
  }).format(fields);
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

/** The partial-failure line: what landed and what a retry will still write. */
export function unsavedRemainderMessage(
  saved: readonly string[],
  remaining: readonly string[],
  locales: readonly string[] | undefined,
  translate: RoomsTranslate,
): string {
  return translate('roomSettings.fields.savedWithRemainder', {
    saved: sentenceList(fieldNames(saved, translate), '', locales),
    remaining: sentenceList(fieldNames(remaining, translate), '', locales),
    count: remaining.length,
  });
}

export interface SectionSaverOptions {
  /** Key of the subject used when no field name is available ("Room details"). */
  emptyLabelKey: string;
  translate: RoomsTranslate;
  destroyRef: DestroyRef;
  /** The reader's locale chain, read when a message is built. */
  locales: () => readonly string[] | undefined;
  toast: TrnToastService;
  /** Which section is saving right now, if any. */
  saving: WritableSignal<'general' | 'access' | null>;
  feedback: Record<
    'general' | 'access',
    WritableSignal<SettingsFeedback | null>
  >;
}

/**
 * Build a settings draft's section saver. It runs a section's writes and publishes the outcome as
 * that section's feedback (plus a toast on failure). `blocked` names fields the user changed but
 * may not write; they stay unsaved.
 */
export function sectionSaver(o: SectionSaverOptions) {
  return (
    section: 'general' | 'access',
    writes: readonly FieldWrite[],
    blocked: readonly string[],
    commit: (saved: ReadonlySet<string>) => void,
  ): void => {
    const setFeedback = o.feedback[section].set.bind(o.feedback[section]);
    const list = (fields: readonly string[]): string =>
      sentenceList(
        fieldNames(fields, o.translate),
        o.translate(o.emptyLabelKey),
        o.locales(),
      );
    if (writes.length === 0) {
      setFeedback({
        tone: 'danger',
        message: o.translate('roomSettings.fields.blockedByPermissions', {
          fields: list(blocked),
        }),
      });
      return;
    }
    o.saving.set(section);
    setFeedback(null);
    saveFields(writes)
      .pipe(takeUntilDestroyed(o.destroyRef))
      .subscribe(({ saved, failed }) => {
        o.saving.set(null);
        commit(new Set(saved));
        const remaining = [...failed, ...blocked];
        if (remaining.length === 0) {
          setFeedback({
            tone: 'success',
            message: o.translate('roomSettings.fields.saved', {
              fields: list(saved),
            }),
          });
          return;
        }
        const message = saved.length
          ? unsavedRemainderMessage(saved, remaining, o.locales(), o.translate)
          : o.translate('roomSettings.fields.notSaved', {
              fields: list(remaining),
            });
        setFeedback({ tone: 'danger', message });
        o.toast.show(message, { duration: 5000, variant: 'danger' });
      });
  };
}

/** Feedback line of a per-user preference form, which also has a pending state. */
export interface PreferenceFeedback {
  readonly tone: 'pending' | 'success' | 'danger';
  readonly message: string;
}

export type PreferenceLoadState =
  'idle' | 'loading' | 'ready' | 'unavailable' | 'failed';
