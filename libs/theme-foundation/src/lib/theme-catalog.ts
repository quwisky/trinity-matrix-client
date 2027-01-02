/** Metadata used to activate and preview one bundled Theme without copying CSS values. */
export interface ThemeCatalogEntry {
  readonly id: string;
  readonly labelKey: string;
  /** Absent for Trinity so the default Theme leaves no carrier on the document root. */
  readonly dataTheme: string | null;
}

/** A user-selectable Mode. `system` resolves to one of the two previewable Modes. */
export interface ThemeModeCatalogEntry {
  readonly id: string;
  readonly labelKey: string;
  /** The root class for a fixed preview, or null when the OS resolves the Mode. */
  readonly previewClass: 'dark' | '' | null;
}

const themes = Object.freeze([
  Object.freeze({
    id: 'trinity',
    labelKey:
      'settings.preference.design-system.appearance.theme.option.trinity',
    dataTheme: null,
  }),
  Object.freeze({
    id: 'amethyst',
    labelKey:
      'settings.preference.design-system.appearance.theme.option.amethyst',
    dataTheme: 'amethyst',
  }),
] as const satisfies readonly ThemeCatalogEntry[]);

const modes = Object.freeze([
  Object.freeze({
    id: 'system',
    labelKey: 'settings.preference.design-system.appearance.mode.option.system',
    previewClass: null,
  }),
  Object.freeze({
    id: 'light',
    labelKey: 'settings.preference.design-system.appearance.mode.option.light',
    previewClass: '',
  }),
  Object.freeze({
    id: 'dark',
    labelKey: 'settings.preference.design-system.appearance.mode.option.dark',
    previewClass: 'dark',
  }),
] as const satisfies readonly ThemeModeCatalogEntry[]);

/** The named visual token set selected independently from Mode. */
export type ThemeId = (typeof themes)[number]['id'];
/** The user's Mode choice, including following the operating system. */
export type ThemeMode = (typeof modes)[number]['id'];
/** A fixed Mode after `system` has resolved. */
export type ResolvedThemeMode = Exclude<ThemeMode, 'system'>;

/** Derive fixed previews from Theme metadata; kept internal to Theme Foundation's package API. */
export function themePreviewCombinations(
  themeEntries: readonly ThemeCatalogEntry[],
  modeEntries: readonly ThemeModeCatalogEntry[],
): readonly Readonly<{ theme: string; mode: string }>[] {
  return Object.freeze(
    themeEntries.flatMap((theme) =>
      modeEntries.flatMap((mode) =>
        mode.previewClass === null
          ? []
          : [Object.freeze({ theme: theme.id, mode: mode.id })],
      ),
    ),
  );
}

const previewCombinations = themePreviewCombinations(
  themes,
  modes,
) as readonly Readonly<{
  theme: ThemeId;
  mode: ResolvedThemeMode;
}>[];

const colorRoles = Object.freeze([
  '--trinity-rail',
  '--trinity-sidebar',
  '--trinity-sidebar-header',
  '--trinity-chat',
  '--trinity-members',
  '--trinity-hover',
  '--trinity-active',
  '--trinity-divider',
  '--trinity-surface',
  '--trinity-surface-frame',
  '--trinity-surface-app',
  '--trinity-surface-sidebar',
  '--trinity-surface-pane',
  '--trinity-surface-navigation-header',
  '--trinity-surface-workspace',
  '--trinity-surface-raised',
  '--trinity-entry-surface-overlay',
  '--trinity-entry-border',
  '--trinity-surface-overlay',
  '--trinity-surface-overlay-footer',
  '--trinity-border-overlay',
  '--trinity-border-sheet-divider',
  '--trinity-surface-floating',
  '--trinity-surface-floating-card',
  '--trinity-surface-panel',
  '--trinity-surface-canvas',
  '--trinity-surface-card',
  '--trinity-surface-popover',
  '--trinity-surface-control',
  '--trinity-neutral-fill-surface',
  '--trinity-neutral-fill-hover-surface',
  '--trinity-neutral-fill-muted-foreground',
  '--trinity-surface-drop-overlay',
  '--trinity-border-subtle',
  '--trinity-border-strong',
  '--trinity-border-control',
  '--trinity-text',
  '--trinity-text-muted',
  '--trinity-text-bright',
  '--trinity-control-foreground',
  '--trinity-control-secondary-foreground',
  '--trinity-control-accent-foreground',
  '--trinity-control-muted-foreground',
  '--trinity-accent',
  '--trinity-accent-hover',
  '--trinity-accent-foreground',
  '--trinity-accent-tint-20',
  '--trinity-accent-tint-30',
  '--trinity-link',
  '--trinity-success',
  '--trinity-success-solid',
  '--trinity-success-solid-foreground',
  '--trinity-success-tint-20',
  '--trinity-warning',
  '--trinity-warning-solid',
  '--trinity-warning-solid-foreground',
  '--trinity-warning-tint-10',
  '--trinity-danger',
  '--trinity-danger-solid',
  '--trinity-danger-solid-foreground',
  '--trinity-danger-solid-hover',
  '--trinity-danger-tint-10',
  '--trinity-danger-tint-20',
  '--trinity-danger-tint-30',
  '--trinity-avatar-1',
  '--trinity-avatar-1-ink',
  '--trinity-avatar-2',
  '--trinity-avatar-2-ink',
  '--trinity-avatar-3',
  '--trinity-avatar-3-ink',
  '--trinity-avatar-4',
  '--trinity-avatar-4-ink',
  '--trinity-avatar-5',
  '--trinity-avatar-5-ink',
  '--trinity-avatar-6',
  '--trinity-avatar-6-ink',
  '--trinity-status-danger-surface',
  '--trinity-status-danger-surface-foreground',
  '--trinity-status-success-surface',
  '--trinity-status-success-surface-foreground',
  '--trinity-status-warning-surface',
  '--trinity-status-warning-surface-foreground',
  '--trinity-status-neutral-surface',
  '--trinity-status-neutral-foreground',
  '--trinity-state-hover-surface',
  '--trinity-state-hover-foreground',
  '--trinity-state-pressed-surface',
  '--trinity-state-pressed-foreground',
  '--trinity-state-selected-surface',
  '--trinity-state-selected-foreground',
  '--trinity-state-selected-hover-surface',
  '--trinity-state-selected-hover-foreground',
  '--trinity-state-attention-surface',
  '--trinity-state-attention-foreground',
  '--trinity-state-attention-action-surface',
  '--trinity-state-attention-action-hover-surface',
  '--trinity-state-attention-action-foreground',
  '--trinity-state-attention-control-foreground',
  '--trinity-state-attention-control-placeholder',
  '--trinity-state-attention-control-border',
  '--trinity-state-attention-control-track-surface',
  '--trinity-state-attention-control-danger',
  '--trinity-focus-ring',
  '--trinity-focus-ring-on-attention',
  '--trinity-focus-ring-halo',
  '--trinity-disabled-surface',
  '--trinity-disabled-foreground',
  '--trinity-disabled-border',
  '--trinity-tooltip-surface',
  '--trinity-tooltip-foreground',
  '--trinity-overlay-scrim',
  '--trinity-camera-scrim',
  '--trinity-qr-surface',
  '--trinity-media-matte',
  '--trinity-text-on-media',
  '--trinity-syntax-plain',
  '--trinity-syntax-keyword',
  '--trinity-syntax-string',
  '--trinity-syntax-number',
  '--trinity-syntax-comment',
  '--trinity-syntax-function',
  '--trinity-syntax-type',
  '--trinity-syntax-variable',
  '--trinity-syntax-punctuation',
] as const);

const elevationRoles = Object.freeze([
  '--trinity-shadow-raised',
  '--trinity-shadow-floating',
  '--trinity-shadow-overlay',
] as const);

/**
 * Theme Foundation's only TypeScript catalog.
 *
 * It intentionally contains identity, carrier and preview metadata, never resolved CSS
 * values. Theme authors may override only the governed semantic color and elevation roles;
 * fonts, assets, arbitrary selectors and Helm/Tailwind mappings stay implementation details.
 */
export const THEME_CATALOG = Object.freeze({
  themes,
  modes,
  defaults: Object.freeze({ theme: 'trinity', mode: 'system' } as const),
  preview: Object.freeze({
    combinations: previewCombinations,
  }),
  authoring: Object.freeze({ colorRoles, elevationRoles }),
});
