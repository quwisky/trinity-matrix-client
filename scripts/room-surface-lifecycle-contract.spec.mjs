import { globSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  workspaceRoot,
  read as source,
  publicMethods,
} from './workspace-sources.mjs';

const featureRoot = 'libs/feature/rooms/src/lib/rooms';
/** The page and the plain classes it owns. */
const pageSource = () =>
  ['rooms.page.ts', 'room-call-view.ts', 'shell-slides.ts']
    .map((file) => source(`${featureRoot}/${file}`))
    .join('\n');

/** The completed #378–#380 contraction has no compatibility caller allowlist.
 * Include specs: setting implementation state in a fixture would bypass the same
 * transitions production callers must use. Behavioral tests and the typecheck gate
 * verify read-only signals, focus, Back, reset, and reveal ordering without pinning
 * the implementation's signal constructors or scheduling operators here.
 */
describe('Room surface lifecycle boundary', () => {
  const lifecycleFile = `${featureRoot}/room-surface-lifecycle.ts`;

  it('exposes read-only state and one synchronous transition', () => {
    const lifecycle = source(lifecycleFile);

    expect(publicMethods(lifecycleFile, 'RoomSurfaceLifecycle')).toEqual([
      'transition',
    ]);
    expect(lifecycle).not.toContain('export interface RoomSurfaceState');
    expect(lifecycle).not.toContain('readonly state =');
    expect(lifecycle).not.toContain('readonly surface =');
  });

  it('routes every message-surface caller through the lifecycle', () => {
    const lifecycle = source(lifecycleFile);
    const messageActions = source(`${featureRoot}/message-actions.service.ts`);
    const accountRouting = source(`${featureRoot}/account-routing.service.ts`);
    const page = pageSource();
    const template = source(`${featureRoot}/rooms.page.html`);

    for (const caller of [messageActions, accountRouting]) {
      expect(caller).toContain('RoomSurfaceLifecycle');
      expect(caller).not.toContain('.rightPanel');
      expect(caller).not.toContain('.messageSearchTarget');
      expect(caller).not.toContain('.jumpRequest');
    }
    expect(template).toContain('roomSurfaces.renderedSurface()');
    expect(template).toContain('roomSurfaces.jumpTarget()');
    expect(template).toContain('roomSurfaces.jumpRevision()');
    expect(template).not.toContain('store.rightPanel()');
    expect(accountRouting).toContain('this.workspace.eventTarget()');
    expect(lifecycle).not.toContain('this.workspace.eventTarget()');
    expect(page).not.toContain('this.workspace.eventTarget()');
  });

  it('takes every Room panel from the Workspace destination, which only it asks to change', () => {
    const lifecycle = source(lifecycleFile);
    expect(lifecycle).toContain('this.workspace.panel()');
    expect(lifecycle).toContain('this.workspace.openPanel(');
    expect(lifecycle).toContain('this.workspace.closePanel(');
    // A remembered roster or temporary surface held beside the URL would let them disagree.
    expect(lifecycle).not.toMatch(/\bmembersRequested\b|\bsurface: null\b/u);

    const callers = globSync(`${featureRoot}/**/*.ts`, {
      cwd: workspaceRoot,
    }).filter((file) => file !== lifecycleFile && !file.endsWith('.spec.ts'));
    expect(
      callers.filter((file) =>
        /\.(?:openPanel|closePanel)\(/u.test(source(file)),
      ),
    ).toEqual([]);
  });

  it('keeps every Room surface and its browser lifecycle out of the shell store and page', () => {
    const store = source(`${featureRoot}/room-shell-store.ts`);
    expect(store).not.toContain('rightPanel');
    expect(store).not.toContain('membersOpen');

    const page = pageSource();
    expect(page).not.toContain('WorkspaceBackService');
    expect(page).not.toContain('BELOW_MEMBERS_QUERY');
    expect(page).not.toContain('manageRightPanelFocus');
    expect(page).not.toContain('activeWorkspaceSurface');

    // Member info is a modal surface over the roster (#1041), not a Room surface.
    const memberActions = source(`${featureRoot}/member-actions.service.ts`);
    expect(memberActions).toContain('TrnSurfaceService');
    expect(memberActions).not.toContain('RoomSurfaceLifecycle');
    expect(memberActions).not.toContain('open-member');
  });

  it('keeps legacy surface compatibility usage at zero, including tests and templates', () => {
    const callers = globSync(['apps/**/*.{ts,html}', 'libs/**/*.{ts,html}'], {
      cwd: workspaceRoot,
    });
    expect(
      callers.filter((file) =>
        /\b(?:rightPanel|messageSearchTarget|jumpRequest|membersOpen)\b/u.test(
          source(file),
        ),
      ),
    ).toEqual([]);
  });

  it('keeps all surface and jump writes inside the implementation, including test setup', () => {
    const callers = globSync(`${featureRoot}/**/*.{ts,html}`, {
      cwd: workspaceRoot,
    }).filter((file) => file !== lifecycleFile);
    expect(
      callers.filter((file) =>
        /\b(?:writableState|membersRequested|revealGeneration)\b|\b(?:renderedSurface|jumpTarget|jumpRevision|membersVisible|membersAreDrawer)\s*\.\s*(?:set|update)\s*\(/u.test(
          source(file),
        ),
      ),
    ).toEqual([]);
  });
});
