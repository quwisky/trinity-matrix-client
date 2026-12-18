import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Once a token layer exists, a raw value beside it is a fork in the vocabulary.
 *
 * This spec checks only literal animations, the remaining enforcement ledger here; other
 * stylesheet literals (font-size, spacing, radius, z-index, hex colours) are guarded by
 * `.stylelintrc.json` (rejecting them) and `scripts/stylelint-suppressions.spec.mjs`
 * (holding the recorded allow-list). The assertion is that the animation set does not GROW.
 * A spec asserting the end state would fail on the day it landed and be deleted the first
 * time it cried wolf. Templates are also checked here to catch what stylelint cannot see.
 */

const workspaceRoot = join(import.meta.dirname, '..');

/**
 * Keyframe animations carry no literal durations any more.
 *
 * They used to, and this was a ledger of the three that did — a recording-pulse, a drawer
 * entrance and an attention flash — deferred because the fast/base/slow scale had no word
 * for them. It does now: `--trinity-duration-pulse` and `--trinity-duration-flash` name the
 * two kinds of motion that are not transitions, and the drawer turned out to be plain
 * `--trinity-duration-base` all along.
 *
 * The ledger is empty and the assertion stays, so it is a floor rather than a description:
 * a new `animation:` with a hand-picked duration re-opens it, and that value cannot be
 * collapsed by the reduced-motion block in `variables.scss` — which is the whole reason to
 * care.
 */
const LITERAL_ANIMATIONS = [];

/** `dvh` height caps that need not give up the iOS keyboard, each with the reason. */
const KEYBOARD_SHRINK_EXEMPT = {
  'libs/application/runtime/src/lib/application-root/application-root.component.html: h-dvh':
    'the root gives up the keyboard as bottom padding, so only an inset change animates',
};

const files = ['libs/**/*.scss', 'apps/**/*.scss']
  .flatMap((pattern) => globSync(pattern, { cwd: workspaceRoot }))
  .filter((file) => !file.includes('node_modules'))
  .sort();

/**
 * The other half of the surface. Tailwind utilities carry the same decisions as the
 * stylesheets — `z-30` is a z-index and `text-primary` is a colour — but they live in
 * templates, so a sweep that reads only `.scss` calls a rule "enforced everywhere" while the
 * one place it is broken sits in a file it never opens. Both escapees below were found that
 * way.
 */
const templates = ['libs/**/*.html', 'apps/**/*.html']
  .flatMap((pattern) => globSync(pattern, { cwd: workspaceRoot }))
  .filter((file) => !file.includes('node_modules'))
  .sort();

const read = (file) => readFileSync(join(workspaceRoot, file), 'utf8');
const globalStyles = read('apps/trinity/src/global.scss');

/**
 * A stylesheet with its comments removed.
 *
 * Prose is not code. The reduced-motion note in `variables.scss` has to quote
 * `animation: … infinite` to explain why collapsing a duration does not stop one, and the
 * sweeps below read that sentence as a violation — the same trap `scroll-behaviour.spec.mjs`
 * hit. Naive on purpose: over-removing text before searching for something that must not
 * appear at all is the safe direction.
 */
const code = (file) =>
  read(file)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '$1');

describe('styling tokens', () => {
  it('reads the stylesheets at all, so an empty sweep cannot pass as a clean one', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it('leaves focus indicators to public and Helm controls that already own one', () => {
    // These selectors are base defaults, while Helm's outline reset and ring live in the later
    // utilities layer. Forgetting either wrapper here can still paint both indicators.
    expect(globalStyles).toContain(
      "input:not([data-slot='input']):focus-visible",
    );
    expect(globalStyles).toContain(
      "select:not([data-slot='input']):focus-visible",
    );
    expect(globalStyles).toContain(
      "textarea:not([data-slot='input'], [data-slot='textarea']):focus-visible",
    );
  });

  it('keeps top toasts below the desktop title row and a phone notch', () => {
    const toaster = globalStyles
      .slice(globalStyles.indexOf('[data-sonner-toaster]'))
      .split('}')[0];
    expect(toaster).toContain('--trinity-title-row-inset');
    expect(toaster).toContain('safe-area-inset-top');
  });

  it('keeps toast-like surfaces off the composer', () => {
    const block = (selector) =>
      globalStyles.slice(globalStyles.indexOf(selector)).split('}')[0];
    expect(block('[data-sonner-toast] [data-content]')).toContain('max-height');
    const feedback = block('.trn-action-feedback {');
    expect(feedback).toMatch(/\btop: max\(/);
    expect(feedback).toContain('--trinity-title-row-inset');
    expect(feedback).not.toMatch(/\bbottom:/);
  });

  it('keeps every viewport-pinned surface and height cap above the iOS keyboard', () => {
    // The iOS WebView stays full height under the keyboard (`resize: 'none'`), so `dvh` and a
    // fixed `bottom: 0` no longer shrink with it. Whatever reaches the bottom of the layout
    // viewport outside the root and the CDK wrapper, and every cap sized from `100dvh` inside
    // that wrapper, gives up `--trinity-keyboard-shrink` itself.
    const rule = (source, selector) =>
      source.slice(source.indexOf(selector)).split('}')[0];
    const shrink = '--trinity-keyboard-shrink';
    expect(
      rule(
        read('libs/feature/rooms/src/lib/rooms/rooms.page.scss'),
        '.chat-members,\n    .chat-panel {',
      ),
    ).toContain(`bottom: var(${shrink}`);
    // Each moves with the keyboard rather than jumping once it has settled.
    const follows = 'var(--trinity-duration-keyboard)';
    const lockCover = read(
      'libs/application/runtime/src/lib/application-root/app-lock-cover/app-lock-cover.component.html',
    );
    expect(lockCover).toContain(shrink);
    expect(lockCover).toContain(`duration-[${follows}]`);
    // ...and with the same head start as the root, or it lags a frame or two behind it.
    const delay = 'var(--trinity-delay-keyboard)';
    expect(lockCover).toContain(`delay-[${delay}]`);
    expect(
      read(
        'libs/application/runtime/src/lib/application-root/application-root.component.html',
      ),
    ).toContain(`delay-[${delay}]`);
    expect(rule(globalStyles, '.cdk-global-overlay-wrapper {')).toContain(
      `var(--trinity-ease-keyboard) ${delay}`,
    );
    expect(
      rule(
        read('libs/feature/rooms/src/lib/rooms/rooms.page.scss'),
        '.chat-members,\n    .chat-panel {',
      ),
    ).toContain(`var(--trinity-ease-keyboard) ${delay}`);

    const caps = [
      'libs/**/*.{scss,css,html,ts}',
      'apps/trinity/src/**/*.{scss,css,html,ts}',
    ]
      .flatMap((pattern) => globSync(pattern, { cwd: workspaceRoot }))
      .filter(
        (file) => !/node_modules|\.storybook|\.(spec|stories)\.ts$/u.test(file),
      )
      .sort()
      .flatMap((file) =>
        [
          // Height declarations and the custom properties that carry one, Tailwind height
          // utilities, and inline pane geometry.
          ...code(file).matchAll(
            /(?:(?:max-|min-)?(?:height|block-size)|--[\w-]+)\s*:[^;{}]*?dvh[^;{}]*;/gu,
          ),
          ...code(file).matchAll(
            /(?<![\w-])(?:max-|min-)?h-(?:\[[^\]\s]*dvh[^\]\s]*\]|dvh)/gu,
          ),
          ...code(file).matchAll(/'(?:calc|min|max)\([^'\n]*dvh[^'\n]*'/gu),
        ].map(([cap]) => `${file}: ${cap.replace(/\s+/gu, ' ')}`),
      );
    expect(caps.length).toBeGreaterThan(0);
    expect(
      caps.filter(
        (cap) => !cap.includes(shrink) && !(cap in KEYBOARD_SHRINK_EXEMPT),
      ),
    ).toEqual([]);
    // An exemption that no longer matches a cap is stale.
    expect(
      Object.keys(KEYBOARD_SHRINK_EXEMPT).filter((cap) => !caps.includes(cap)),
    ).toEqual([]);
  });

  it('uses the motion tokens for every transition', () => {
    // A literal duration cannot be collapsed by the reduced-motion block in variables.scss,
    // so it keeps moving for a user who asked it not to — the blanket `!important` in
    // global.scss is what still catches those, and it is meant to go away.
    const raw = files.filter((file) =>
      /transition:[^;]*\d+(\.\d+)?m?s/.test(code(file)),
    );

    expect(raw).toEqual([]);
  });

  it('keeps the literal keyframe durations to the recorded ledger', () => {
    const raw = files.filter((file) =>
      /animation:[^;]*\d+(\.\d+)?m?s/.test(code(file)),
    );

    // Equality, not a subset: an entry that gets migrated must leave the ledger, or the
    // ledger stops describing the tree and starts excusing it. It is empty now, so this
    // reads as "no SCSS stylesheet may hand-pick an animation duration".
    //
    // SCSS only: `files` globs `*.scss`, so Theme Foundation's Tailwind adapter — which is hand-written
    // wiring and does carry keyframes — is outside it. Nothing there hand-picks a duration
    // today, so this is a gap in reach rather than a miss, and widening the glob is a
    // separate change because the CSS file's `@theme` blocks are a different kind of thing.
    expect(raw).toEqual([...LITERAL_ANIMATIONS].sort());
  });

  it('reads the templates at all, so an empty sweep cannot pass as a clean one', () => {
    expect(templates.length).toBeGreaterThan(0);
  });

  it('uses the z-index scale in templates too, not a raw Tailwind layer', () => {
    // `z-30` on the mobile scrim was the one escapee, and it is exactly the shape that
    // matters: nothing related it to `--trinity-z-panel: 40`, the panel it must sit behind,
    // so renumbering the scale would have tied them with source order deciding.
    const raw = templates.filter((file) =>
      /class="[^"]*\bz-\d+\b/.test(read(file)),
    );

    expect(raw).toEqual([]);
  });

  it('paints accent TEXT with text-link, never with the text-primary fill', () => {
    // `--primary` aliases `--trinity-accent`, a fill: `:root.dark` never overrides it, so
    // `text-primary` renders blurple at 2.74:1 on the settings canvas. `text-link` maps to
    // the measured text role (see the note in Theme Foundation's Tailwind adapter). The negative lookahead is
    // load-bearing — `text-primary-foreground` is the ON-accent colour, a correct and
    // unrelated utility that sits on `bg-primary` fills.
    const offenders = templates.filter((file) =>
      /\btext-primary\b(?!-)/.test(read(file)),
    );

    expect(offenders).toEqual([]);
  });

  it('contains sideways scrolling wherever a surface scrolls sideways', () => {
    // iOS now has the WebView's back/forward swipe enabled, so a horizontal scroll that
    // reaches its end continues into the gesture and navigates away. Every `overflow-x`
    // surface therefore has to say the scroll stops with it. Checked as a pairing rather
    // than by eye, because the failure only shows on a device with the gesture — every
    // desktop browser looks fine.
    // COUNTED, not "does the file mention it anywhere". A file with two scrolling surfaces
    // and one containment reads as clean to a presence check, which is exactly the state
    // this guard's own first draft passed in. Counting is still not pairing: two
    // containments on the SAME surface would satisfy it for two scrollers. Scoping each
    // declaration to its rule is what would close that, and is more machinery than the
    // failure so far justifies — this catches the one that actually happened.
    const offenders = files.filter((file) => {
      const source = code(file);
      const scrolls = (source.match(/overflow-x:\s*(?:auto|scroll)/g) ?? [])
        .length;
      const contained = (source.match(/overscroll-behavior-x/g) ?? []).length;
      return scrolls > contained;
    });

    expect(offenders).toEqual([]);
  });

  it('claims an axis wherever a swipe gesture is attached', () => {
    // A horizontal gesture the browser has not been told about is a gesture the browser
    // eats: it treats the drag as a scroll or an overscroll navigation and the handler never
    // sees a move. `touch-action` is what claims the axis, and it is invisible to jsdom and
    // to every desktop run — the gesture simply works with a mouse and silently does not on a
    // phone. So the pairing is checked here instead: a template that hosts a swipe must have
    // a stylesheet that declares it.
    const GESTURE_HOSTS = [
      {
        template: 'libs/feature/rooms/src/lib/rooms/rooms.page.html',
        directive: 'trnDrawerSwipe',
        styles: 'libs/feature/rooms/src/lib/rooms/rooms.page.scss',
        selector: '.chat-body',
      },
      // The gesture host is not where the touch LANDS. `touch-action` is resolved by walking
      // up from the touch point and stopping at the nearest scroll container, so the claim on
      // `.chat-body` never reaches a finger that starts on the timeline or on the drawer's own
      // list — both scrollers. Measured: with only the host declaring it, the browser sent one
      // `pointermove` and then `pointercancel`, and the gesture never ran on a device. These
      // two are the surfaces the swipe actually begins on.
      {
        template: 'libs/feature/rooms/src/lib/rooms/rooms.page.html',
        directive: 'trnDrawerSwipe',
        styles:
          'libs/feature/rooms/src/lib/message-list/_message-list-shared.scss',
        selector: '.scroll',
      },
      {
        template: 'libs/feature/rooms/src/lib/rooms/rooms.page.html',
        directive: 'trnDrawerSwipe',
        styles:
          'libs/feature/rooms/src/lib/member-list/member-list.component.scss',
        selector: '.members',
      },
      // The message swipe (#222) begins on the SAME scroller, and depends on the same claim.
      // Listed separately rather than folded into the row above because the two gestures are
      // independent: deleting `swipe-through` while only one of them exists must still fail,
      // and a reader deleting it needs to see both names. The row itself declares no
      // `touch-action` of its own on purpose — `.msg`'s value IS consulted (resolution
      // includes the nearest scroll container), and `none` there would intersect to `none`
      // and take vertical scrolling away from the timeline.
      {
        template:
          'libs/feature/rooms/src/lib/message-list/message-list.component.html',
        directive: 'swipeDirection',
        styles:
          'libs/feature/rooms/src/lib/message-list/_message-list-shared.scss',
        selector: '.scroll',
      },
    ];

    // Scoped to the HOST RULE, not the file. A neighbouring rule in the same stylesheet may
    // declare `touch-action` too, so a file-level check stays green after the gesture surface
    // loses its own — which is exactly what this guard's first draft did.
    const ruleFor = (styles, selector) => {
      const at = code(styles).indexOf(`${selector} {`);
      return at < 0
        ? ''
        : code(styles).slice(at, code(styles).indexOf('}', at));
    };

    // `swipe-through` is the mixin that declares it; either spelling counts.
    const claims = (rule) =>
      rule.includes('touch-action') || rule.includes('swipe-through');

    const unclaimed = GESTURE_HOSTS.filter(
      ({ template, directive, styles, selector }) =>
        read(template).includes(directive) &&
        !claims(ruleFor(styles, selector)),
    );

    expect(unclaimed).toEqual([]);
  });
});
