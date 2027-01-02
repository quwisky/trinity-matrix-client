import { describe, expect, it } from 'vitest';
import {
  validateCurrentWebHost,
  validateWebHostContract,
} from './web-host-contract.mjs';

function validInput() {
  return {
    project: {
      tags: ['type:app', 'role:app', 'capability:composition'],
      targets: {
        build: {
          executor: '@angular/build:application',
          outputs: ['{workspaceRoot}/www'],
          options: {
            outputPath: { base: 'www', browser: '' },
            assets: [
              {
                glob: 'matrix_sdk_crypto_wasm_bg.wasm',
                output: 'assets/crypto',
              },
            ],
          },
          configurations: {
            production: {
              serviceWorker: 'apps/trinity/ngsw-config.json',
            },
          },
        },
      },
    },
    e2eProject: {
      targets: {
        'web-e2e': {
          options: {
            command: 'pnpm exec nx run trinity-e2e-web:production-pwa',
          },
        },
      },
    },
    webE2EProject: {
      targets: {
        'production-pwa': {
          options: {
            command:
              'node e2e/support/run-playwright.mts --config=e2e/web/playwright.production-pwa.config.mts --build=trinity:build:production --bundle-manifest',
          },
        },
      },
    },
    main: [
      "import { provideTrinityApplication, startApplicationRuntime } from '@trinity/application/runtime';",
      'provideTrinityApplication({',
      'provideServiceWorker(',
      '!isInstalledNativePlatform()',
      '!isElectronRenderer()',
      '.then(startApplicationRuntime)',
    ].join('\n'),
    composition: [
      'provideBrowserGlobalErrorListeners()',
      'provide: APPLICATION_RUNTIME_ADAPTER',
      'provide: WORKSPACE_APPLICATION_SURFACE_PRESENTER',
      'applicationCapabilityProviders(options)',
    ].join('\n'),
    capacitor: "webDir: 'www'",
    electron: "const src = join(repoRoot, 'www')",
    ngsw: {
      assetGroups: [
        {
          name: 'app',
          installMode: 'prefetch',
          resources: {
            files: [
              '/manifest.webmanifest',
              ...LAZY_CHUNKS.map((c) => `!${c}`),
              '!/hu-*.js',
            ],
          },
        },
        {
          name: 'lazy-features',
          installMode: 'lazy',
          resources: { files: LAZY_CHUNKS },
        },
        {
          name: 'i18n',
          installMode: 'lazy',
          resources: {
            files: ['/assets/i18n/**', `!${ENGLISH_CATALOGS}`, '/hu-*.js'],
          },
        },
        {
          name: 'assets',
          installMode: 'prefetch',
          resources: {
            files: ['/assets/**', '!/assets/i18n/**', ENGLISH_CATALOGS],
          },
        },
      ],
    },
  };
}

const LAZY_CHUNKS = [
  '/config-editor.component-*.js',
  '/server-admin.routes-*.js',
];
const ENGLISH_CATALOGS = '/assets/i18n/*/en.json';

function errorsAfter(mutate) {
  const input = validInput();
  mutate(input);
  const errors = [];
  validateWebHostContract(input, errors);
  return errors;
}

describe('web host contract', () => {
  it('validates the production host', () => {
    expect(validateCurrentWebHost).not.toThrow();
  });

  it('rejects product implementation imports from the thin host', () => {
    const errors = errorsAfter((input) => {
      input.main +=
        "\nimport { PushService } from '@trinity/data-access/notifications';";
    });

    expect(errors).toContain(
      'Web host main.ts imports product implementation: @trinity/data-access/notifications',
    );
  });

  it('rejects side-effect product implementation imports from the thin host', () => {
    const errors = errorsAfter((input) => {
      input.main += "\nimport '@trinity/feature/settings';";
    });

    expect(errors).toContain(
      'Web host main.ts imports product implementation: @trinity/feature/settings',
    );
  });

  it('does not accept required ownership markers in comments', () => {
    const errors = errorsAfter((input) => {
      input.composition = input.composition.replace(
        'applicationCapabilityProviders(options)',
        '// applicationCapabilityProviders(options)',
      );
    });

    expect(errors).toContain(
      'Application composition is missing ownership marker: applicationCapabilityProviders(options)',
    );
  });

  it('does not accept required ownership markers in string literals', () => {
    const errors = errorsAfter((input) => {
      input.composition = input.composition.replace(
        'applicationCapabilityProviders(options)',
        "const decoy = 'applicationCapabilityProviders(options)'",
      );
    });

    expect(errors).toContain(
      'Application composition is missing ownership marker: applicationCapabilityProviders(options)',
    );
  });

  it('requires the imported application runtime starter to be invoked', () => {
    const errors = errorsAfter((input) => {
      input.main = input.main.replace('.then(startApplicationRuntime)', '');
    });

    expect(errors).toContain(
      'Web host main.ts is missing composition marker: .then(startApplicationRuntime)',
    );
  });

  it.each(LAZY_CHUNKS)('keeps %s out of the install prefetch', (chunk) => {
    const prefetched = errorsAfter((input) => {
      const app = input.ngsw.assetGroups.find((g) => g.name === 'app');
      app.resources.files = ['/manifest.webmanifest', '/*.js'];
    });
    const missing = errorsAfter((input) => {
      input.ngsw.assetGroups = input.ngsw.assetGroups.filter(
        (g) => g.name !== 'lazy-features',
      );
    });

    expect(prefetched).toContain(
      `Web service worker must not prefetch ${chunk}`,
    );
    expect(missing).toContain(`Web service worker must cache ${chunk} lazily`);
  });

  it('prefetches the English catalogs and leaves other languages lazy', () => {
    const lazyEnglish = errorsAfter((input) => {
      const i18n = input.ngsw.assetGroups.find((g) => g.name === 'i18n');
      i18n.resources.files = ['/assets/i18n/**'];
    });
    const excludedAfterInclude = errorsAfter((input) => {
      const assets = input.ngsw.assetGroups.find((g) => g.name === 'assets');
      assets.resources.files = [
        '/assets/**',
        ENGLISH_CATALOGS,
        '!/assets/i18n/**',
      ];
    });
    const message =
      'Web service worker must prefetch the English translation files and cache other languages lazily';

    expect(errorsAfter(() => undefined)).toEqual([]);
    expect(lazyEnglish).toContain(message);
    expect(excludedAfterInclude).toContain(message);
  });

  it.each(['app', 'i18n'])(
    'caches the translated emoji names only for who reads them (%s)',
    (name) => {
      const errors = errorsAfter((input) => {
        const { resources } = input.ngsw.assetGroups.find(
          (g) => g.name === name,
        );
        resources.files = resources.files.filter((f) => !f.includes('hu-'));
      });

      expect(errors).toContain(
        'Web service worker must cache the translated emoji names with the translations',
      );
    },
  );

  it('rejects a host artifact that diverges from wrapper input', () => {
    const errors = errorsAfter((input) => {
      input.project.targets.build.options.outputPath.base = 'dist/web';
    });

    expect(errors).toContain(
      'Web host build must emit the flat shared www artifact',
    );
  });
});
