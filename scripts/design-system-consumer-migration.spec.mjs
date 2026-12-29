import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  stripMarkupComments,
  stripSourceComments,
} from './source-style-blocks.mjs';

/**
 * Freeze the completed application-consumer migrations from #397 through #401.
 *
 * This guard makes authentication, Trust, Settings, every Rooms consumer, startup, routing and
 * host-shell consumers a closed set: comments cannot satisfy it, vendor imports cannot bypass the
 * public tier, and retired aliases or unlayered component rules cannot quietly return.
 */

const workspaceRoot = join(import.meta.dirname, '..');
const migratedRoomsRoot = 'libs/feature/rooms/src/lib';
const migratedRoomNavigationRoots = [
  'libs/feature/rooms/src/lib/account-picker',
  'libs/feature/rooms/src/lib/channel-sidebar',
  'libs/feature/rooms/src/lib/server-rail',
];
const migratedConversationRoots = [
  'libs/feature/rooms/src/lib/message-actions',
  'libs/feature/rooms/src/lib/message-composer',
  'libs/feature/rooms/src/lib/message-list',
  'libs/feature/rooms/src/lib/message-reactions',
  'libs/feature/rooms/src/lib/message-receipts',
  'libs/feature/rooms/src/lib/message-reply-preview',
  'libs/feature/rooms/src/lib/message-row',
  'libs/feature/rooms/src/lib/message-thread-summary',
  'libs/feature/rooms/src/lib/message-time',
  'libs/feature/rooms/src/lib/message-toolbar',
  'libs/feature/rooms/src/lib/media-attachment',
  'libs/feature/rooms/src/lib/media-bubble',
  'libs/feature/rooms/src/lib/pinned',
  'libs/feature/rooms/src/lib/reaction-picker',
  'libs/feature/rooms/src/lib/reactions-dialog',
  'libs/feature/rooms/src/lib/thread',
  'libs/feature/rooms/src/lib/voice-message',
];
const migratedRoots = [
  'apps/trinity/src/app',
  'libs/application/runtime/src/lib',
  'libs/feature/auth/src/lib',
  'libs/feature/crypto/src/lib',
  migratedRoomsRoot,
  'libs/feature/server-admin/src/lib',
  'libs/feature/settings/src/lib',
];
const read = (file) => readFileSync(join(workspaceRoot, file), 'utf8');
const productionSources = [
  ...globSync(
    migratedRoots.flatMap((root) => [
      `${root}/**/*.ts`,
      `${root}/**/*.html`,
      `${root}/**/*.scss`,
    ]),
    { cwd: workspaceRoot },
  ),
]
  .filter(
    (file) =>
      !file.endsWith('.spec.ts') &&
      !file.endsWith('.stories.ts') &&
      !file.endsWith('test-setup.ts'),
  )
  .sort();
const templates = productionSources.filter((file) => file.endsWith('.html'));
const roomTemplates = templates.filter((file) =>
  file.startsWith(`${migratedRoomsRoot}/`),
);
const settingsTemplates = templates.filter((file) =>
  file.startsWith('libs/feature/settings/src/lib/'),
);
const roomNavigationTemplates = templates.filter(
  (file) =>
    migratedRoomNavigationRoots.some((root) => file.startsWith(`${root}/`)) ||
    file === 'libs/feature/rooms/src/lib/rooms/rooms.page.html' ||
    file ===
      'libs/feature/rooms/src/lib/room-header/room-header.component.html' ||
    file ===
      'libs/feature/rooms/src/lib/room-header/room-call-button/room-call-button.component.html',
);
const conversationTemplates = templates.filter((file) =>
  migratedConversationRoots.some((root) => file.startsWith(`${root}/`)),
);
const typescript = productionSources.filter((file) => file.endsWith('.ts'));
const roomTypescript = typescript.filter((file) =>
  file.startsWith(`${migratedRoomsRoot}/`),
);

const markup = (file) => stripMarkupComments(read(file));
const source = (file) => stripSourceComments(read(file));
const tagsFrom = (files, selector) =>
  files.flatMap((file) =>
    [...markup(file).matchAll(selector)].map(([tag]) => [file, tag]),
  );
const tags = (selector) => tagsFrom(templates, selector);

const RAW_ROOM_BUTTONS = {
  // Listbox, grid and picker options with their own focus or selection.
  'expression-picker/expression-picker.component.html': 1,
  'expression-picker/expression-sheet.component.html': 1,
  'gif-picker/gif-picker.component.html': 1,
  'sticker-picker/sticker-picker.component.html': 1,
  'message-composer/composer-suggestions/composer-suggestions.component.html': 3,
  'message-search/search-sender-picker/search-sender-picker.component.html': 2,
  // Whole rows or tiles carrying avatars, previews or media.
  'call-card/call-card.component.html': 1,
  'channel-sidebar/sidebar-room-list/sidebar-room-list.component.html': 1,
  'channel-sidebar/sidebar-room-list/sidebar-room-row/sidebar-room-row.component.html': 1,
  'inbox/inbox-row/inbox-row.component.html': 1,
  'media-bubble/media-bubble.component.html': 5,
  'member-info/member-profile-tab/member-profile-tab.component.html': 1,
  'member-info/member-rooms-tab/member-rooms-tab.component.html': 1,
  'member-list/member-list.component.html': 1,
  'message-reply-preview/message-reply-preview.component.html': 1,
  'message-search/message-search.component.html': 4, // toggle chips and one result row
  'pinned/pinned-messages-panel.component.html': 1,
  'quick-switcher/quick-switcher.component.html': 1,
  'room-state-viewer/room-state-viewer.component.html': 2,
  'shared/add-images-tile/add-images-tile.component.html': 1,
  'thread/threads-list.component.html': 1,
  'user-picker/user-picker.component.html': 1,
  // Timeline metadata targets.
  'message-reactions/message-reactions.component.html': 1,
  'message-receipts/message-receipts.component.html': 1,
  'message-row/message-row.component.html': 5, // adds the sender name and its avatar twin
  'message-thread-summary/message-thread-summary.component.html': 1,
  'message-toolbar/message-toolbar.component.html': 1,
  // Toggle chips.
  'poll/poll.component.html': 1,
  // Header titles.
  'room-header/room-header.component.html': 2,
  // Floating timeline pills.
  'message-list/message-list.component.html': 2,
};

describe('migrated application design-system consumers', () => {
  it('is a non-vacuous public-tier-only production slice', () => {
    expect(productionSources.length).toBeGreaterThan(0);
    expect(templates.length).toBeGreaterThan(0);

    const imports = typescript.flatMap((file) =>
      [...source(file).matchAll(/from\s+['"]([^'"]+)['"]/gu)].map(
        ([, specifier]) => [file, specifier],
      ),
    );
    expect(imports.length).toBeGreaterThan(0);
    expect(
      imports.filter(([, specifier]) =>
        /^(?:@angular\/cdk|@ctrl\/ngx-emoji-mart|@ng-icons|@spartan-ng|@trinity\/helm)/u.test(
          specifier,
        ),
      ),
    ).toEqual([]);
  });

  it('keeps raw Rooms buttons to the reviewed set', () => {
    const inlineButtons = roomTypescript.flatMap((file) =>
      [...read(file).matchAll(/\btemplate:\s*`([^`]*)`/gu)].flatMap(
        ([, html]) =>
          [...stripMarkupComments(html).matchAll(/<button\b[^>]*>/gu)].map(
            ([tag]) => [file, tag],
          ),
      ),
    );
    // Non-vacuous: Rooms has inline-template buttons, so a broken scan can't pass by finding none.
    expect(inlineButtons.length).toBeGreaterThan(0);

    const counts = {};
    for (const [file, tag] of [
      ...tagsFrom(roomTemplates, /<button\b[^>]*>/gu),
      ...inlineButtons,
    ]) {
      if (/\b(?:trnBtn|trnIconButton|trnTab|trnDropdownMenu\w*)\b/u.test(tag)) {
        continue;
      }
      const key = file.slice(migratedRoomsRoot.length + 1);
      counts[key] = (counts[key] ?? 0) + 1;
    }
    expect(counts).toEqual(RAW_ROOM_BUTTONS);
  });

  it('uses only canonical Trinity button, card and overlay vocabulary', () => {
    const buttons = tags(/<(?:button|a)\b[^>]*\btrnBtn\b[^>]*>/gu);
    expect(buttons.length).toBeGreaterThan(0);

    for (const [file, tag] of buttons) {
      expect(tag, file).not.toMatch(
        /\bvariant\s*=\s*['"](?:default|destructive|outline|ghost|link)['"]/u,
      );
      expect(tag, file).not.toMatch(
        /\bsize\s*=\s*['"](?:default|icon(?:-(?:xs|sm|lg))?)['"]/u,
      );
      expect(tag, file).not.toMatch(
        /\bclass\s*=\s*['"][^'"]*(?:bg-|border-|font-|h-|leading-|p[trblxy]?-|ring-|rounded-|shadow-|text-|tracking-|hover:|focus:)[^'"]*['"]/u,
      );
    }

    const settingsButtons = tagsFrom(settingsTemplates, /<button\b[^>]*>/gu);
    expect(settingsButtons.length).toBeGreaterThan(0);
    for (const [file, tag] of settingsButtons) {
      expect(tag, file).toMatch(/\b(?:trnBtn|trnIconButton)\b/u);
    }

    const settingsAvatars = tagsFrom(
      settingsTemplates,
      /<trn-avatar\b[^>]*>/gu,
    );
    for (const [file, tag] of settingsAvatars) {
      expect(tag, file).not.toMatch(
        /(?:\[size\]|\bsize)\s*=\s*['"](?:\d+(?:\.\d+)?|\d+(?:\.\d+)?(?:px|rem|em))['"]/u,
      );
    }

    const settingsIcons = tagsFrom(settingsTemplates, /<trn-icon\b[^>]*>/gu);
    for (const [file, tag] of settingsIcons) {
      expect(tag, file).not.toMatch(
        /\bsize\s*=\s*['"]\d+(?:\.\d+)?(?:px|rem|em)['"]/u,
      );
    }

    expect(roomNavigationTemplates).not.toHaveLength(0);

    const roomAvatars = tagsFrom(roomTemplates, /<trn-avatar\b[^>]*>/gu);
    expect(roomAvatars.length).toBeGreaterThan(0);
    for (const [file, tag] of roomAvatars) {
      expect(tag, file).not.toMatch(
        /(?:\[size\]|\bsize)\s*=\s*['"](?:\d+(?:\.\d+)?|\d+(?:\.\d+)?(?:px|rem|em))['"]/u,
      );
    }

    const roomIcons = tagsFrom(roomTemplates, /<trn-icon\b[^>]*>/gu);
    expect(roomIcons.length).toBeGreaterThan(0);
    for (const [file, tag] of roomIcons) {
      expect(tag, file).not.toMatch(
        /\bsize\s*=\s*['"]\d+(?:\.\d+)?(?:px|rem|em)['"]/u,
      );
    }

    for (const [file, tag] of tagsFrom(
      roomTemplates,
      /<trn-banner\b[^>]*>/gu,
    )) {
      expect(tag, file).not.toMatch(/\btone\s*=/u);
    }

    for (const [file, tag] of tagsFrom(
      roomTemplates,
      /<trn-spinner\b[^>]*>/gu,
    )) {
      expect(tag, file).not.toMatch(
        /\bclass\s*=\s*['"][^'"]*\btext-(?:base|\[[^\]]+\])\b/u,
      );
    }

    for (const [file, tag] of tagsFrom(
      roomTemplates,
      /<trn-empty-state\b[^>]*>/gu,
    )) {
      expect(tag, file).not.toMatch(/\bsize\s*=/u);
      expect(tag, file).not.toMatch(/\btone\s*=/u);
    }

    // The chat composer is a single-line input that grows, while the public textarea recipe is
    // deliberately multi-line. Reapplying it makes its utility-layer minimum override the
    // feature-owned geometry and leaves the recording replacement 21px shorter.
    const composerInputs = tagsFrom(
      roomTemplates,
      /<textarea\b[^>]*\bclass\s*=\s*['"][^'"]*\bcomposer__input\b[^'"]*['"][^>]*>/gu,
    );
    expect(composerInputs).toHaveLength(1);
    expect(composerInputs[0]?.[1]).not.toMatch(/\btrnTextarea\b/u);

    for (const [file, tag] of tagsFrom(
      roomTemplates,
      /<trn-page-header\b[^>]*>/gu,
    )) {
      expect(tag, file).not.toMatch(/\bvariant\s*=\s*['"](?:page|chat)['"]/u);
    }
    for (const [file, tag] of tagsFrom(
      roomTemplates,
      /<[^>]*\btrnDropdownMenuItem\b[^>]*>/gu,
    )) {
      expect(tag, file).not.toMatch(
        /\bvariant\s*=\s*['"](?:default|destructive)['"]/u,
      );
    }

    // The account menu sheet (with Accounts in view as its second page) and the rail's "+N"
    // sheet are the room-navigation dialogs; both build on the shared shell.
    const roomNavigationShells = tagsFrom(
      roomNavigationTemplates,
      /<trn-dialog-shell\b[^>]*>/gu,
    );
    expect(roomNavigationShells.map(([file]) => file).sort()).toEqual([
      'libs/feature/rooms/src/lib/channel-sidebar/account-menu-sheet/account-menu-sheet.component.html',
      'libs/feature/rooms/src/lib/server-rail/rail-unread-overflow-sheet/rail-unread-overflow-sheet.component.html',
    ]);
    for (const [file, tag] of roomNavigationShells) {
      expect(tag, file).toMatch(/\bsize="sm"/u);
    }
    expect(
      tagsFrom(roomNavigationTemplates, /<[^>]*\btrnOverlaySurface\b[^>]*>/gu),
    ).toHaveLength(0);

    const accountCheckboxes = tagsFrom(
      roomNavigationTemplates,
      /<[^>]*\btrnDropdownMenuCheckbox\b[^>]*>/gu,
    );
    expect(accountCheckboxes).toHaveLength(1);
    expect(accountCheckboxes[0]?.[1]).toMatch(
      /\[lockedSelection\]\s*=\s*"isActive"/u,
    );
    expect(
      markup(
        'libs/feature/rooms/src/lib/account-picker/account-picker.component.html',
      ),
    ).toMatch(/\[trnLockedSelection\]\s*=\s*"locked"/u);

    const cards = tags(/<[^>]*\btrnCard\b[^>]*>/gu);
    expect(cards.length).toBeGreaterThan(0);
    expect(cards).toEqual(
      expect.arrayContaining([
        expect.arrayContaining([
          expect.any(String),
          expect.stringMatching(/\bvariant="muted"/u),
        ]),
      ]),
    );

    const surfaces = tags(/<[^>]*\btrnOverlaySurface\b[^>]*>/gu);
    // Settings dialogs and System Status consume one public layout owning their surface.
    expect(surfaces.length).toBeGreaterThan(0);
    for (const [file, tag] of surfaces) {
      expect(tag, file).toMatch(/\bvariant="neutral"/u);
    }
    expect(
      surfaces
        .map(([, tag]) => tag.match(/\bsize="([^"]+)"/u)?.[1] ?? 'dynamic')
        .sort(),
    ).toEqual(['lg', ...Array(3).fill('md'), ...Array(2).fill('sm')]);
    expect(
      surfaces
        .map(([, tag]) => tag.match(/\blayout="([^"]+)"/u)?.[1] ?? 'dynamic')
        .sort(),
    ).toEqual(['fullscreen', ...Array(5).fill('popover')]);

    // Room dialogs build on the shared shell, which picks the dialog, sheet or fullscreen
    // presentation itself; none keeps its own surface or its own sheet switch.
    for (const name of [
      'room-link-preview/room-link-preview',
      'reactions-dialog/reactions-dialog',
      'edit-history/edit-history',
    ]) {
      const template = source(
        `libs/feature/rooms/src/lib/${name}.component.html`,
      );
      expect(template, name).toMatch(/<trn-dialog-shell\b/u);
      expect(template, name).not.toMatch(/\bsheet\(\)|\bwide\(\)\s*\?/u);
    }
    expect(
      source(
        'libs/feature/rooms/src/lib/edit-history/edit-history.component.html',
      ),
    ).toMatch(/<trn-dialog-shell[^>]*\bsize="xl"/u);

    // Member info is a dialog or sheet on the shared shell and, embedded in settings, a panel
    // surface of its own; it no longer takes its surface through host directive inputs. The
    // Room surface slot no longer renders it (#1041).
    const memberInfoDir =
      'libs/feature/rooms/src/lib/member-info/member-info.component';
    expect(source(`${memberInfoDir}.html`)).toMatch(/<trn-dialog-shell\b/u);
    expect(source(`${memberInfoDir}.ts`)).not.toMatch(/hostDirectives/u);
    expect(
      tagsFrom(
        ['libs/feature/rooms/src/lib/rooms/rooms.page.html'],
        /<trn-member-info\b[^>]*>/gu,
      ),
    ).toHaveLength(0);

    // Message source uses a deliberately small inline template, so it is not part of the
    // external-markup collection above. Pin its complete public surface vocabulary here rather
    // than letting that one remaining Room overlay fall outside the migration guard.
    const messageSource = source(
      'libs/feature/rooms/src/lib/message-source/message-source.component.ts',
    );
    expect(messageSource).toMatch(/<trn-dialog-shell[\s\S]{0,160}\bsize="xl"/u);
    expect(messageSource).not.toMatch(
      /\bvariant="(?:default|destructive|outline|ghost|link)"|\bsize="(?:default|icon(?:-(?:xs|sm|lg))?)"/u,
    );

    const conversationSurfaces = tagsFrom(
      conversationTemplates,
      /<[^>]*\btrnOverlaySurface\b[^>]*>/gu,
    );
    expect(conversationSurfaces).not.toHaveLength(0);
    for (const [file, tag] of conversationSurfaces) {
      expect(tag, file).toMatch(/\bvariant="neutral"/u);
      expect(tag, file).toMatch(/\bsize="md"/u);
    }
    expect(
      conversationSurfaces
        .map(([, tag]) => tag.match(/\blayout="([^"]+)"/u)?.[1] ?? 'dynamic')
        .sort(),
    ).toEqual(['popover', 'popover', 'popover']);
  });

  it('uses cold finite alert commands and canonical danger variants', () => {
    const authored = typescript.map(source).join('\n');
    expect(authored).toContain('.confirm$(');
    expect(authored).toContain('.prompt$(');
    expect(authored).toContain('.openAndWait$');
    expect(authored).not.toMatch(/\.(?:confirm|prompt)\s*\(/u);
    expect(authored).not.toMatch(/\.openAndWait\s*\(/u);
    expect(authored).not.toMatch(/\bdestructive\s*:\s*true\b/u);
    expect(authored).not.toMatch(/\bvariant\s*:\s*['"]destructive['"]/u);
    expect(authored).not.toMatch(/\brole\s*:\s*['"]destructive['"]/u);
    expect(authored).not.toMatch(/\bside\s*:/u);
  });

  it('keeps every component stylesheet in the named components layer', () => {
    const roomStyles = productionSources
      .filter(
        (file) =>
          file.startsWith(`${migratedRoomsRoot}/`) && file.endsWith('.scss'),
      )
      .map(source)
      .join('\n');
    expect(roomStyles).not.toMatch(
      /var\(--(?:background|foreground|card|popover|primary|secondary|muted|accent|destructive|success|warning|border|input|ring)\b/u,
    );
    expect(roomStyles).not.toMatch(/#[\da-f]{3,8}\b|\b(?:rgb|hsl)a?\(/iu);
  });
});
