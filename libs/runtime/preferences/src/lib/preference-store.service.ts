import {
  Injectable,
  computed,
  inject,
  signal,
  type Signal,
  type WritableSignal,
} from '@angular/core';
import {
  Observable,
  concatMap,
  defer,
  finalize,
  from,
  map,
  of,
  switchMap,
  toArray,
} from 'rxjs';
import {
  PreferenceCatalogService,
  assertPreferenceDescriptor,
} from './preference-catalog.service';
import {
  type PreferenceCatalogEntry,
  type PreferenceCommandOutcome,
  type PreferenceContext,
  type PreferenceDescriptor,
  type PreferenceFailure,
  type PreferenceHydrationOutcome,
  type PreferenceState,
  type PreferenceValue,
} from './preference.models';
import { hydratePreference, readSavedPreference } from './preference-hydration';
import {
  encodeStoredPreference,
  preferenceContextKey,
  preferenceFailureState,
  preferenceHydrationOutcome,
  preferenceScopeFailure,
  preferenceStorageCommandFailure,
  preferenceStorageFailure,
  preferenceStorageRequest,
  rejectedPreferenceCommand,
  unavailablePreferenceCommand,
} from './preference-store.helpers';
import {
  PREFERENCE_STORAGE_ADAPTER,
  type PreferenceStorageRemoveRequest,
} from './preference-storage';
import {
  removePreferenceStorage,
  writePreferenceStorage,
} from './preference-storage.operations';

type PreferenceCell = WritableSignal<PreferenceState<PreferenceValue>>;

@Injectable({ providedIn: 'root' })
export class PreferenceStoreService {
  private readonly catalog = inject(PreferenceCatalogService);
  private readonly adapter = inject(PREFERENCE_STORAGE_ADAPTER, {
    optional: true,
  });
  private readonly cells = new Map<string, PreferenceCell>();
  /** The latest choice being saved for each cell, which a retry must not write over. */
  private readonly saving = new Map<
    PreferenceCell,
    { readonly value: PreferenceValue }
  >();
  private readonly cellOwners = new Map<
    string,
    {
      readonly context: PreferenceContext;
      readonly descriptor: PreferenceDescriptor<PreferenceValue>;
    }
  >();
  private readonly descriptorsById = new Map<
    string,
    PreferenceDescriptor<PreferenceValue>
  >();

  state(
    id: string,
    context: PreferenceContext,
  ): Signal<PreferenceState<PreferenceValue>> {
    return this.cell(this.requireDescriptor(id), context).asReadonly();
  }

  value(id: string, context: PreferenceContext): Signal<PreferenceValue> {
    const state = this.state(id, context);
    return computed(() => state().value);
  }

  valueFor(
    descriptor: PreferenceDescriptor<PreferenceValue>,
    context: PreferenceContext,
  ): Signal<PreferenceValue> {
    const state = this.stateFor(descriptor, context);
    return computed(() => state().value);
  }

  stateFor<T extends PreferenceValue>(
    descriptor: PreferenceDescriptor<T>,
    context: PreferenceContext,
  ): Signal<PreferenceState<T>> {
    this.rememberDescriptor(descriptor);
    return this.cell(descriptor, context).asReadonly() as Signal<
      PreferenceState<T>
    >;
  }

  /**
   * The saved value, read without hydrating: no cell changes, no migration written back and
   * no storage write. Missing, unreadable or invalid values answer the descriptor's default.
   */
  readSaved<T extends PreferenceValue>(
    descriptor: PreferenceDescriptor<T>,
    context: PreferenceContext,
  ): Observable<T> {
    return defer(() =>
      this.adapter
        ? readSavedPreference(this.adapter, descriptor, context)
        : of(descriptor.defaultValue),
    );
  }

  entries(
    section: string,
    context: PreferenceContext,
  ): readonly PreferenceCatalogEntry[] {
    return this.catalog
      .forSection(section)
      .filter((descriptor) => descriptor.scope === context.kind)
      .map((descriptor) => this.catalogEntry(descriptor, context));
  }

  hydrate(
    context: PreferenceContext,
    preferenceIds?: readonly string[],
  ): Observable<PreferenceHydrationOutcome> {
    return defer(() => {
      if (!preferenceIds) {
        return this.hydrateSelected(
          context,
          this.catalog.descriptors.filter(
            (descriptor) => descriptor.scope === context.kind,
          ),
        );
      }
      const selected: PreferenceDescriptor<PreferenceValue>[] = [];
      const missing: PreferenceFailure[] = [];
      for (const id of preferenceIds) {
        const descriptor = this.catalog.descriptor(id);
        if (descriptor) {
          selected.push(descriptor);
        } else {
          missing.push({
            preferenceId: id,
            recovery: 'fix-value',
            diagnostic: { code: 'preference-not-registered' },
          });
        }
      }
      return this.hydrateSelected(context, selected, missing);
    });
  }

  hydrateDescriptors(
    context: PreferenceContext,
    descriptors: readonly PreferenceDescriptor<PreferenceValue>[],
  ): Observable<PreferenceHydrationOutcome> {
    return defer(() => {
      descriptors.forEach((descriptor) => this.rememberDescriptor(descriptor));
      return this.hydrateSelected(context, descriptors);
    });
  }

  /**
   * Read only the failed preferences again. A default is written only over a stored value that
   * is still rejected: one that could not be read may be the opposite of the default.
   */
  recoverHydration(
    context: PreferenceContext,
    failures: readonly PreferenceFailure[],
  ): Observable<PreferenceHydrationOutcome> {
    return defer(() => {
      const selected = [
        ...new Map(
          failures.map((failure) => [failure.preferenceId, failure]),
        ).values(),
      ];
      return from(selected).pipe(
        concatMap((failure) => {
          const descriptor =
            this.catalog.descriptor(failure.preferenceId) ??
            this.descriptorsById.get(failure.preferenceId);
          if (!descriptor || descriptor.scope !== context.kind) {
            return of(failure);
          }
          return this.hydrateOne(descriptor, context).pipe(
            switchMap((unread) =>
              unread?.recovery === 'reset-preference' &&
              !this.saving.has(this.cell(descriptor, context))
                ? this.save(descriptor, context, descriptor.defaultValue)
                : of(unread),
            ),
          );
        }),
        toArray(),
        map(preferenceHydrationOutcome),
      );
    });
  }

  private save(
    descriptor: PreferenceDescriptor<PreferenceValue>,
    context: PreferenceContext,
    value: PreferenceValue,
  ): Observable<PreferenceFailure | null> {
    return this.setPreference(descriptor, context, value).pipe(
      map((outcome) =>
        outcome.kind === 'completed'
          ? null
          : {
              preferenceId: descriptor.id,
              recovery: outcome.recovery,
              diagnostic: outcome.diagnostic,
            },
      ),
    );
  }

  set(
    id: string,
    context: PreferenceContext,
    candidate: unknown,
  ): Observable<PreferenceCommandOutcome> {
    return defer(() => {
      const descriptor = this.catalog.descriptor(id);
      if (!descriptor) {
        return of(
          rejectedPreferenceCommand('preference-not-registered', 'fix-value'),
        );
      }
      return this.setPreference(descriptor, context, candidate);
    });
  }

  setPreference(
    descriptor: PreferenceDescriptor<PreferenceValue>,
    context: PreferenceContext,
    candidate: unknown,
  ): Observable<PreferenceCommandOutcome> {
    return defer(() => {
      this.rememberDescriptor(descriptor);
      if (descriptor.scope !== context.kind) {
        return of(
          rejectedPreferenceCommand(
            'preference-scope-mismatch',
            'select-matching-scope',
          ),
        );
      }
      const validation = descriptor.validate(candidate);
      if (validation.kind === 'rejected') {
        return of({
          kind: 'rejected',
          recovery: 'fix-value',
          diagnostic: { code: 'preference-validation-rejected' },
        } as const);
      }
      if (!this.adapter) {
        return of(
          unavailablePreferenceCommand('preference-storage-unavailable'),
        );
      }
      const request = preferenceStorageRequest(descriptor, context);
      const cell = this.cell(descriptor, context);
      const choice = { value: validation.value };
      this.saving.set(cell, choice);
      return writePreferenceStorage(this.adapter, {
        ...request,
        payload: encodeStoredPreference(
          descriptor.persistence.migration.currentVersion,
          validation.value,
        ),
      }).pipe(
        map((outcome) => {
          if (outcome.kind === 'completed') {
            cell.set({
              kind: 'ready',
              value: validation.value,
            });
            return { kind: 'completed' } as const;
          }
          return preferenceStorageCommandFailure(outcome);
        }),
        finalize(() => {
          if (this.saving.get(cell) === choice) this.saving.delete(cell);
        }),
      );
    });
  }

  reset(
    id: string,
    context: PreferenceContext,
  ): Observable<PreferenceCommandOutcome> {
    return defer(() => {
      const descriptor = this.catalog.descriptor(id);
      if (!descriptor) {
        return of(
          rejectedPreferenceCommand('preference-not-registered', 'fix-value'),
        );
      }
      return this.setPreference(descriptor, context, descriptor.defaultValue);
    });
  }

  /**
   * Remove every stored account- and conversation-scoped value of `accountId`, for the
   * catalog, the descriptors seen this session and `descriptors`, and reset their cells.
   * Only for an account that can never sign in again: ordinary removal keeps these values.
   */
  forgetAccount(
    accountId: string,
    descriptors: readonly PreferenceDescriptor<PreferenceValue>[] = [],
  ): Observable<PreferenceCommandOutcome> {
    return defer(() => {
      descriptors.forEach((descriptor) => this.rememberDescriptor(descriptor));
      const adapter = this.adapter;
      if (!adapter) {
        return of(
          unavailablePreferenceCommand('preference-storage-unavailable'),
        );
      }
      const scoped = [
        ...new Set([
          ...this.catalog.descriptors,
          ...this.descriptorsById.values(),
        ]),
      ].filter(
        (descriptor) =>
          descriptor.scope === 'account' || descriptor.scope === 'conversation',
      );
      return from(scoped).pipe(
        concatMap((descriptor) => {
          const request: PreferenceStorageRemoveRequest = {
            key: descriptor.persistence.key,
            sensitivity: descriptor.sensitivity,
            storage: descriptor.storage,
            context:
              descriptor.scope === 'account'
                ? { kind: 'account', accountId }
                : { kind: 'every-conversation', accountId },
          };
          return removePreferenceStorage(adapter, request);
        }),
        toArray(),
        map((outcomes): PreferenceCommandOutcome => {
          this.resetAccountCells(accountId);
          for (const outcome of outcomes) {
            if (outcome.kind !== 'completed') {
              return preferenceStorageCommandFailure(outcome);
            }
          }
          return { kind: 'completed' };
        }),
      );
    });
  }

  private resetAccountCells(accountId: string): void {
    for (const [key, owner] of this.cellOwners) {
      const { context, descriptor } = owner;
      if (
        (context.kind === 'account' || context.kind === 'conversation') &&
        context.accountId === accountId
      ) {
        this.cells.get(key)?.set({
          kind: 'default',
          value: descriptor.defaultValue,
        });
      }
    }
  }

  private catalogEntry(
    descriptor: PreferenceDescriptor<PreferenceValue>,
    context: PreferenceContext,
  ): PreferenceCatalogEntry {
    const state = this.state(descriptor.id, context);
    const condition = descriptor.editor.visibleWhen;
    const dependency = condition
      ? this.state(condition.preferenceId, context)
      : undefined;
    const visible = computed(
      () =>
        !condition ||
        (dependency ? dependency().value === condition.equals : false),
    );
    return {
      id: descriptor.id,
      owner: descriptor.owner,
      section: descriptor.section,
      order: descriptor.order,
      scope: descriptor.scope,
      defaultValue: descriptor.defaultValue,
      sensitivity: descriptor.sensitivity,
      storage: descriptor.storage,
      export: descriptor.export,
      editor: descriptor.editor,
      state,
      visible,
      set: (value) => this.set(descriptor.id, context, value),
    };
  }

  private hydrateSelected(
    context: PreferenceContext,
    selected: readonly PreferenceDescriptor<PreferenceValue>[],
    initialFailures: readonly PreferenceFailure[] = [],
  ): Observable<PreferenceHydrationOutcome> {
    const descriptors = selected.filter(
      (descriptor) => descriptor.scope === context.kind,
    );
    const mismatches = selected
      .filter((descriptor) => descriptor.scope !== context.kind)
      .map((descriptor) => preferenceScopeFailure(descriptor.id));
    return from(descriptors).pipe(
      concatMap((descriptor) => this.hydrateOne(descriptor, context)),
      toArray(),
      map((results) =>
        preferenceHydrationOutcome([
          ...initialFailures,
          ...mismatches,
          ...results,
        ]),
      ),
    );
  }

  private hydrateOne(
    descriptor: PreferenceDescriptor<PreferenceValue>,
    context: PreferenceContext,
  ): Observable<PreferenceFailure | null> {
    const cell = this.cell(descriptor, context);
    if (!this.adapter) {
      const failure = preferenceStorageFailure(
        descriptor.id,
        'preference-storage-unavailable',
      );
      cell.set(preferenceFailureState(descriptor.defaultValue, failure));
      return of(failure);
    }
    const before = cell();
    return hydratePreference(this.adapter, descriptor, context).pipe(
      switchMap((result) => {
        const current = cell();
        // A ready value was read or saved this session: a failed read says nothing against it.
        if (current.kind === 'ready' && result.failure) return of(null);
        // Saved during this read, which may have written an older value back while migrating it.
        if (current.kind === 'ready' && current !== before) {
          return this.save(
            descriptor,
            context,
            (this.saving.get(cell) ?? current).value,
          );
        }
        cell.set(result.state);
        return of(result.failure);
      }),
    );
  }

  private cell(
    descriptor: PreferenceDescriptor<PreferenceValue>,
    context: PreferenceContext,
  ): PreferenceCell {
    this.rememberDescriptor(descriptor);
    if (descriptor.scope !== context.kind) {
      throw new Error(
        `Preference '${descriptor.id}' cannot use '${context.kind}' scope.`,
      );
    }
    const key = `${preferenceContextKey(context)}\u0000${descriptor.id}`;
    let cell = this.cells.get(key);
    if (!cell) {
      cell = signal<PreferenceState<PreferenceValue>>({
        kind: 'default',
        value: descriptor.defaultValue,
      });
      this.cells.set(key, cell);
      this.cellOwners.set(key, { context, descriptor });
    }
    return cell;
  }

  private requireDescriptor(id: string): PreferenceDescriptor<PreferenceValue> {
    const descriptor = this.catalog.descriptor(id);
    if (!descriptor) throw new Error(`Unknown preference '${id}'.`);
    return descriptor;
  }

  private rememberDescriptor(
    descriptor: PreferenceDescriptor<PreferenceValue>,
  ): void {
    const known = this.descriptorsById.get(descriptor.id);
    if (known && known !== descriptor) {
      throw new Error(
        `Preference '${descriptor.id}' was supplied with conflicting descriptors.`,
      );
    }
    if (!known) {
      assertPreferenceDescriptor(descriptor);
      this.descriptorsById.set(descriptor.id, descriptor);
    }
  }
}
