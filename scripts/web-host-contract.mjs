import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const workspaceRoot = join(import.meta.dirname, '..');

function read(path) {
  return readFileSync(join(workspaceRoot, path), 'utf8');
}

function readJson(path) {
  return JSON.parse(read(path));
}

function withoutComments(source, preserveStrings = true) {
  let result = '';
  let index = 0;
  let quote;

  while (index < source.length) {
    const character = source[index];
    const next = source[index + 1];

    if (quote) {
      result += preserveStrings ? character : character === '\n' ? '\n' : ' ';
      if (character === '\\') {
        result += preserveStrings ? (next ?? '') : next === '\n' ? '\n' : ' ';
        index += 2;
        continue;
      }
      if (character === quote) quote = undefined;
      index += 1;
      continue;
    }

    if (character === "'" || character === '"' || character === '`') {
      quote = character;
      result += preserveStrings ? character : ' ';
      index += 1;
      continue;
    }
    if (character === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') index += 1;
      result += '\n';
      index += 1;
      continue;
    }
    if (character === '/' && next === '*') {
      index += 2;
      while (
        index < source.length &&
        !(source[index] === '*' && source[index + 1] === '/')
      ) {
        if (source[index] === '\n') result += '\n';
        index += 1;
      }
      index += 2;
      continue;
    }
    result += character;
    index += 1;
  }

  return result;
}

function imports(source) {
  const executableSource = withoutComments(source);
  return [
    ...executableSource.matchAll(
      /(?:from\s+|import\s*\(\s*|import\s*)['"]([^'"]+)['"]/gu,
    ),
  ].map((match) => match[1]);
}

/** Chunks the install must not download: the config editor and the server admin pages. */
const LAZY_CHUNKS = [
  '/config-editor.component-*.js',
  '/server-admin.routes-*.js',
];
/** The emoji names of each language but English, downloaded when first needed. */
const TRANSLATED_EMOJI = '/hu-*.js';

export function validateWebHostContract(input, errors) {
  const {
    project,
    e2eProject,
    webE2EProject,
    main,
    composition,
    capacitor,
    electron,
    ngsw,
  } = input;
  const executableMain = withoutComments(main, false);
  const executableComposition = withoutComments(composition, false);
  for (const tag of ['type:app', 'role:app', 'capability:composition']) {
    if (!project.tags?.includes(tag)) errors.push(`Web host is missing ${tag}`);
  }

  const mainLines = main.trimEnd().split('\n').length;
  if (mainLines > 60) {
    errors.push(
      `Web host main.ts must stay thin (60 lines max, found ${mainLines})`,
    );
  }
  for (const specifier of imports(main)) {
    if (/^@trinity\/(?:components|data-access|feature)\//u.test(specifier)) {
      errors.push(
        `Web host main.ts imports product implementation: ${specifier}`,
      );
    }
  }
  for (const required of [
    'provideTrinityApplication({',
    'provideServiceWorker(',
    '.then(startApplicationRuntime)',
    '!isInstalledNativePlatform()',
    '!isElectronRenderer()',
  ]) {
    if (!executableMain.includes(required)) {
      errors.push(
        `Web host main.ts is missing composition marker: ${required}`,
      );
    }
  }

  for (const required of [
    'provideBrowserGlobalErrorListeners()',
    'provide: APPLICATION_RUNTIME_ADAPTER',
    'provide: WORKSPACE_APPLICATION_SURFACE_PRESENTER',
    'applicationCapabilityProviders(options)',
  ]) {
    if (!executableComposition.includes(required)) {
      errors.push(
        `Application composition is missing ownership marker: ${required}`,
      );
    }
  }

  const build = project.targets?.build;
  if (
    build?.executor !== '@angular/build:application' ||
    build?.outputs?.[0] !== '{workspaceRoot}/www' ||
    build?.options?.outputPath?.base !== 'www' ||
    build?.options?.outputPath?.browser !== ''
  ) {
    errors.push('Web host build must emit the flat shared www artifact');
  }
  if (
    build?.configurations?.production?.serviceWorker !==
    'apps/trinity/ngsw-config.json'
  ) {
    errors.push(
      'Web host production build must emit the Angular service worker',
    );
  }
  const cryptoAsset = build?.options?.assets?.find(
    (asset) => asset.glob === 'matrix_sdk_crypto_wasm_bg.wasm',
  );
  if (cryptoAsset?.output !== 'assets/crypto') {
    errors.push('Web host build must emit crypto WASM under assets/crypto');
  }

  if (
    webE2EProject.targets?.['production-pwa']?.options?.command !==
    'node e2e/support/run-playwright.mts --config=e2e/web/playwright.production-pwa.config.mts --build=trinity:build:production --bundle-manifest'
  ) {
    errors.push(
      'Web host must expose the production Web/PWA Playwright target',
    );
  }
  if (
    e2eProject.targets?.['web-e2e']?.options?.command !==
    'pnpm exec nx run trinity-e2e-web:production-pwa'
  ) {
    errors.push(
      'Web host compatibility target must delegate to trinity-e2e-web',
    );
  }
  if (!/webDir:\s*['"]www['"]/u.test(capacitor)) {
    errors.push('Capacitor must consume the shared www artifact unchanged');
  }
  if (!/const src = join\(repoRoot, ['"]www['"]\)/u.test(electron)) {
    errors.push('Electron must consume the shared www artifact unchanged');
  }

  const appGroup = ngsw.assetGroups?.find((group) => group.name === 'app');
  const assetGroup = ngsw.assetGroups?.find((group) => group.name === 'assets');
  if (
    appGroup?.installMode !== 'prefetch' ||
    !appGroup.resources?.files?.includes('/manifest.webmanifest')
  ) {
    errors.push('Web service worker must prefetch the installable app shell');
  }
  const lazyGroup = ngsw.assetGroups?.find(
    (group) => group.name === 'lazy-features',
  );
  for (const chunk of LAZY_CHUNKS) {
    if (appGroup?.resources?.files?.includes(`!${chunk}`) !== true) {
      errors.push(`Web service worker must not prefetch ${chunk}`);
    }
    if (
      lazyGroup?.installMode !== 'lazy' ||
      lazyGroup.resources?.files?.includes(chunk) !== true
    ) {
      errors.push(`Web service worker must cache ${chunk} lazily`);
    }
  }
  if (
    assetGroup?.installMode !== 'prefetch' ||
    !assetGroup.resources?.files?.includes('/assets/**')
  ) {
    errors.push(
      'Web service worker must prefetch shared assets and crypto WASM',
    );
  }
  // Angular applies asset globs in order, so the include must follow the i18n exclude.
  const i18nGroup = ngsw.assetGroups?.find((group) => group.name === 'i18n');
  if (
    appGroup?.resources?.files?.includes(`!${TRANSLATED_EMOJI}`) !== true ||
    i18nGroup?.resources?.files?.includes(TRANSLATED_EMOJI) !== true
  ) {
    errors.push(
      'Web service worker must cache the translated emoji names with the translations',
    );
  }
  const assetFiles = assetGroup?.resources?.files ?? [];
  if (
    i18nGroup?.installMode !== 'lazy' ||
    i18nGroup.resources?.files?.includes(`!${ENGLISH_CATALOGS}`) !== true ||
    assetFiles.lastIndexOf(ENGLISH_CATALOGS) <
      assetFiles.lastIndexOf('!/assets/i18n/**')
  ) {
    errors.push(
      'Web service worker must prefetch the English translation files and cache other languages lazily',
    );
  }
}

const ENGLISH_CATALOGS = '/assets/i18n/*/en.json';

export function validateCurrentWebHost() {
  const errors = [];
  validateWebHostContract(
    {
      project: readJson('apps/trinity/project.json'),
      e2eProject: readJson('e2e/project.json'),
      webE2EProject: readJson('e2e/web/project.json'),
      main: read('apps/trinity/src/main.ts'),
      composition: read(
        'libs/application/runtime/src/lib/composition/trinity-application.providers.ts',
      ),
      capacitor: read('capacitor.config.ts'),
      electron: read('electron/scripts/copy-www.mjs'),
      ngsw: readJson('apps/trinity/ngsw-config.json'),
    },
    errors,
  );
  if (errors.length > 0) {
    throw new Error(errors.map((error) => `- ${error}`).join('\n'));
  }
}

async function runCli() {
  validateCurrentWebHost();
  process.stdout.write(
    'Web host contract is valid (thin composition, shared artifact, production PWA verification).\n',
  );
}

if (import.meta.main) {
  await runCli();
}
