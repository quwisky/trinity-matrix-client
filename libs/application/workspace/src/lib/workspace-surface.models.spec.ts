import { describe, expect, it } from 'vitest';
import {
  sameWorkspaceApplicationSurface,
  serverAdminHistoryOf,
} from './workspace-surface.models';

describe('serverAdminHistoryOf', () => {
  it('reads the record of an entry of the area', () => {
    const record = { depth: 2, cold: false, beneath: 'users' };

    expect(serverAdminHistoryOf({ trnServerAdmin: record })).toBe(record);
  });

  it.each([null, undefined, { navigationId: 1 }])(
    'takes an entry with the state %o for one opened by a link',
    (state) => {
      expect(serverAdminHistoryOf(state)).toEqual({ depth: 0, cold: true });
    },
  );
});

describe('sameWorkspaceApplicationSurface', () => {
  it('matches System status by its open section', () => {
    expect(
      sameWorkspaceApplicationSurface(
        { kind: 'system-status', section: 'support' },
        { kind: 'system-status', section: 'support' },
      ),
    ).toBe(true);
    expect(
      sameWorkspaceApplicationSurface(
        { kind: 'system-status', section: 'support' },
        { kind: 'system-status', section: 'overview' },
      ),
    ).toBe(false);
    expect(
      sameWorkspaceApplicationSurface(
        { kind: 'system-status', section: 'support' },
        { kind: 'settings', section: 'support' },
      ),
    ).toBe(false);
  });

  it('matches server administration by section, whatever the account', () => {
    expect(
      sameWorkspaceApplicationSurface(
        { kind: 'server-admin', section: 'users', accountId: '@a:hs' },
        { kind: 'server-admin', section: 'users', accountId: '@b:hs' },
      ),
    ).toBe(true);
    expect(
      sameWorkspaceApplicationSurface(
        { kind: 'server-admin', section: 'users', accountId: '@a:hs' },
        { kind: 'server-admin', section: null, accountId: '@a:hs' },
      ),
    ).toBe(false);
  });

  it('matches the account menu by kind alone', () => {
    expect(
      sameWorkspaceApplicationSurface(
        { kind: 'account-menu' },
        { kind: 'account-menu' },
      ),
    ).toBe(true);
    expect(
      sameWorkspaceApplicationSurface(
        { kind: 'account-menu' },
        { kind: 'system-status', section: 'overview' },
      ),
    ).toBe(false);
  });
});
