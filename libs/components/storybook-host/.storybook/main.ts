import { type StorybookConfig } from '@storybook/angular-vite';

/**
 * One Storybook for the whole public component tier. Stories are globbed out of the sibling
 * libraries so each lives beside its component; this project owns no source and exists so
 * `@nx/storybook/plugin` can infer the `storybook` / `build-storybook` targets.
 *
 * A few capability-owned presentational components keep their isolated visual contracts, so
 * their exact directories are included without sweeping stateful feature pages.
 * The vendored Helm kit stays excluded.
 */
const config: StorybookConfig = {
  stories: [
    '../../*/src/**/*.stories.@(ts|tsx|mdx)',
    '../../../feature/rooms/src/lib/media-bubble/*.stories.@(ts|tsx|mdx)',
    '../../../feature/rooms/src/lib/message-toolbar/*.stories.@(ts|tsx|mdx)',
    '../../../feature/rooms/src/lib/attention/*.stories.@(ts|tsx|mdx)',
    '../../../application/runtime/src/lib/application-root/system-status/*.stories.@(ts|tsx|mdx)',
  ],
  // A story of a translated component loads its text the way the app does.
  staticDirs: [
    { from: '../../../../apps/trinity/src/assets/i18n', to: '/assets/i18n' },
  ],
  addons: ['@storybook/addon-a11y'],
  framework: {
    name: '@storybook/angular-vite',
    options: {
      // Off: it shells out to a compodoc that is not installed ("Generating documentation with
      // Compodoc: undefined").
      compodoc: false,
    },
  },
};

export default config;
