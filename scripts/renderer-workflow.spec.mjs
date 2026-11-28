/** Production consumers share a verified renderer; intentional development builds stay independent. */
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { workflow } from './workspace-sources.mjs';

const root = resolve(import.meta.dirname, '..');
const read = (path) => readFileSync(resolve(root, path), 'utf8');
const yaml = (path) => parse(read(path));
const json = (path) => JSON.parse(read(path));
const ci = workflow('ci.yml');
const renderer = workflow('_renderer.yml');
const restore = yaml('.github/actions/restore-verified-renderer/action.yml');
const usesRestore = (step) =>
  step.uses === './.github/actions/restore-verified-renderer';

describe('verified renderer workflow boundary', () => {
  it('builds production exactly once through one same-commit reusable layer', () => {
    expect(ci.jobs.renderer.uses).toBe('./.github/workflows/_renderer.yml');
    expect(ci.jobs.renderer.with.sha).toBe('${{ github.sha }}');
    expect(ci.jobs.renderer.permissions).toEqual({ contents: 'read' });
    expect(Object.keys(renderer.on)).toEqual(['workflow_call']);
    expect(Object.keys(renderer.jobs)).toEqual(['renderer']);
    const job = renderer.jobs.renderer;
    expect(job.uses).toBeUndefined();
    expect(job.permissions).toEqual({ contents: 'read' });
    // The event's commit, bound to inputs.sha by `assert-source` before the build. An
    // explicit `ref:` reopens CodeQL's cache-poisoning alert on the schedule trigger.
    expect(job.steps[0].with).toEqual({ 'persist-credentials': false });
    expect(job.env.TRINITY_RENDERER_SHA).toBe('${{ inputs.sha }}');
    const assertSource = job.steps.findIndex(
      (step) => step.run === 'node scripts/renderer-artifact.mjs assert-source',
    );
    expect(assertSource).toBeGreaterThan(0);
    expect(assertSource).toBeLessThan(
      job.steps.findIndex((step) => step.run?.includes('nx build trinity')),
    );
    expect(
      job.steps.filter((step) => step.run?.includes('nx build trinity')),
    ).toEqual([
      {
        run: 'pnpm nx build trinity --configuration=production --skipNxCache',
      },
    ]);
    const build = job.steps.findIndex((step) =>
      step.run?.includes('nx build trinity'),
    );
    expect(job.steps[build + 1].run).toBe(
      'node scripts/startup-bundle-ceiling.mjs www',
    );
    expect(job.steps.find((step) => step.id === 'manifest').run).toBe(
      'pnpm nx run scripts:record-renderer',
    );
    const upload = job.steps.find((step) => step.id === 'upload');
    expect(upload.with.path.split('\n').filter(Boolean)).toEqual([
      'www/',
      'dist/web-bundle-manifest.json',
      'dist/web-bundle-manifest.json.sha256',
    ]);
    expect(upload.with['include-hidden-files']).toBe(true);
    expect(upload.with['if-no-files-found']).toBe('error');
    for (const identity of [
      'github.run_id',
      'github.run_attempt',
      'github.sha',
    ]) {
      expect(ci.jobs.renderer.with['artifact-name']).toContain(identity);
    }
    for (const job of Object.values(ci.jobs)) {
      for (const step of job.steps ?? []) {
        expect(step.run ?? '').not.toMatch(
          /pnpm build|nx (?:build trinity|run trinity:build:production)/,
        );
      }
    }
  });

  it.each(['desktop', 'e2e', 'mobile-e2e', 'ios-native-build'])(
    'restores explicit coordinates before %s consumes production',
    (id) => {
      const job = ci.jobs[id];
      expect(job.needs).toContain('renderer');
      expect(job.if).toContain("needs.renderer.result == 'success'");
      expect(job.permissions).toEqual({ contents: 'read', actions: 'read' });
      expect(job.environment).toBeUndefined();
      const action = job.steps.find(usesRestore);
      expect(action.with).toEqual({
        sha: '${{ needs.renderer.outputs.sha }}',
        'source-run-id': '${{ github.run_id }}',
        'artifact-id': '${{ needs.renderer.outputs.artifact-id }}',
        'artifact-name': '${{ needs.renderer.outputs.artifact-name }}',
        'manifest-digest': '${{ needs.renderer.outputs.manifest-digest }}',
        destination: 'dist/renderer-download',
      });
      // The restore action binds this checkout to the renderer's SHA (HEAD check).
      expect(job.steps[0].with).toEqual({ 'persist-credentials': false });
    },
  );

  it('validates metadata before download and publishes prebuilt mode only after verification', () => {
    const steps = restore.runs.steps;
    expect(steps[0].run).toBe('node scripts/renderer-artifact.mjs prepare');
    expect(steps[1].with['artifact-ids']).toBe('${{ inputs.artifact-id }}');
    expect(steps[1].with['run-id']).toBe('${{ inputs.source-run-id }}');
    expect(steps[1].with.name).toBeUndefined();
    expect(steps[2].run).toBe('node scripts/renderer-artifact.mjs restore');
    // The consumer's checkout has no `ref:`; these bind it to the renderer's SHA.
    expect(steps[0].env.TRINITY_RENDERER_SHA).toBe('${{ inputs.sha }}');
    expect(steps[2].env.TRINITY_RENDERER_SHA).toBe('${{ inputs.sha }}');
    expect(JSON.stringify(restore)).not.toContain('TRINITY_E2E_PREBUILT_WWW=1');
  });

  it.each(['assert-source', 'prepare', 'restore'])(
    'refuses %s when the checkout is not the renderer commit',
    (command) => {
      let failure;
      try {
        execFileSync(
          process.execPath,
          [resolve(root, 'scripts/renderer-artifact.mjs'), command],
          {
            cwd: root,
            env: { ...process.env, TRINITY_RENDERER_SHA: '0'.repeat(40) },
            stdio: 'pipe',
          },
        );
      } catch (error) {
        failure = error;
      }
      expect(failure?.status).toBe(1);
      expect(String(failure?.stderr)).toContain(
        'Renderer SHA differs from checked-out commit',
      );
    },
  );

  it('restores production after development prerequisites and preserves development builds', () => {
    const steps = ci.jobs.e2e.steps;
    const restored = steps.findIndex(usesRestore);
    expect(restored).toBeGreaterThan(
      steps.findIndex((step) => step.id === 'prerequisites'),
    );
    expect(restored).toBeLessThan(
      steps.findIndex((step) => step.id === 'renderer'),
    );
    expect(read('scripts/ci-prerequisites.mjs')).toContain(
      'trinity:build:development',
    );
    expect(
      json('e2e/components/project.json').targets.styling.options.command,
    ).toContain('--build=trinity:build:development');
    expect(read('e2e/support/run-playwright.mts')).toContain(
      "options.bundleManifest && environment['TRINITY_E2E_PREBUILT_WWW'] === '1'",
    );
    expect(
      ci.jobs.desktop.steps.find((step) => step.id === 'electron').run,
    ).toContain('pnpm nx run trinity-e2e-electron:full-prebuilt');
    expect(read('e2e/mobile/run.mts')).toContain(
      'Android CI requires the verified prebuilt renderer',
    );
  });

  it('compiles iOS unsigned on the selected macOS toolchain and retains failure diagnostics', () => {
    const job = ci.jobs['ios-native-build'];
    expect(job['runs-on']).toBe('macos-26');
    expect(
      job.steps.some((step) => step.run?.includes('xcodebuild -version')),
    ).toBe(true);
    expect(
      job.steps.some((step) =>
        step.run?.includes('xcrun --sdk iphonesimulator --show-sdk-version'),
      ),
    ).toBe(true);
    expect(job.steps.find((step) => step.id === 'ios').run).toContain(
      'nx run trinity-ios:build-prebuilt',
    );
    const upload = job.steps.find((step) =>
      step.uses?.startsWith('actions/upload-artifact@'),
    );
    expect(upload.if).toContain(
      "!cancelled() && steps.ios.outputs.started == 'true'",
    );
    expect(upload.with.path).toContain('xcodebuild.log');
    expect(upload.with.path).toContain('build.xcresult');
    expect(upload.with['if-no-files-found']).toBe('error');
    expect(job.steps.at(-1).run).toBe('git diff --exit-code');
  });

  it('pins external actions and keeps the reusable workflow and composite unprivileged', () => {
    for (const document of [renderer, restore]) {
      expect(JSON.stringify(document)).not.toMatch(
        /secrets|id-token|packages|environment/,
      );
      const steps =
        document.runs?.steps ??
        Object.values(document.jobs).flatMap((job) => job.steps);
      for (const step of steps) {
        if (step.uses && !step.uses.startsWith('./'))
          expect(step.uses).toMatch(/@[a-f0-9]{40}$/);
      }
    }
  });
});

describe('prebuilt host target contracts', () => {
  it('preserves prior Xcode results when the local prebuilt compiler is invoked twice', () => {
    const directory = mkdtempSync(join(tmpdir(), 'trinity-ios-command-'));
    try {
      const cwd = join(directory, 'ios');
      mkdirSync(cwd);
      const compiler = join(directory, 'xcodebuild');
      // Exercise the actual shell command, substituting only the unavailable compiler.
      writeFileSync(
        compiler,
        '#!/usr/bin/env node\nconst fs = require("node:fs"); const path = process.argv[process.argv.indexOf("-resultBundlePath") + 1]; fs.mkdirSync(path); fs.appendFileSync(process.env.XCODE_TEST_PATHS, path + "\\n");\n',
      );
      chmodSync(compiler, 0o755);
      const paths = join(directory, 'paths');
      const command =
        json('ios/project.json').targets['build-prebuilt'].options.command;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        execFileSync('bash', ['-c', command], {
          cwd,
          env: {
            ...process.env,
            PATH: `${directory}:${process.env.PATH}`,
            XCODE_TEST_PATHS: paths,
          },
        });
      }
      const results = readFileSync(paths, 'utf8').trim().split('\n');
      expect(new Set(results).size).toBe(2);
      expect(results.every((path) => existsSync(resolve(cwd, path)))).toBe(
        true,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each(['android', 'ios'])(
    '%s verifies both original and copied payload without a renderer dependency',
    (host) => {
      const targets = json(`${host}/project.json`).targets;
      const sync = targets['sync-prebuilt'];
      expect(sync.dependsOn ?? []).toEqual([]);
      expect(sync.cache).toBe(false);
      expect(sync.options.parallel).toBe(false);
      const copied =
        host === 'ios'
          ? 'ios/App/App/public'
          : 'android/app/src/main/assets/public';
      expect(sync.options.commands).toEqual([
        'node scripts/web-bundle-manifest.mjs verify dist/web-bundle-manifest.json www',
        `pnpm exec cap sync ${host}`,
        `node scripts/web-bundle-manifest.mjs verify-with-extras dist/web-bundle-manifest.json ${copied} cordova.js cordova_plugins.js`,
      ]);
      // The prebuilt build consumes the verified copy, never the renderer build. iOS also
      // runs its TrinityPush, TrinityAppLockCore and TrinityCryptoCore package tests first; they have no
      // renderer dependency.
      expect(targets['build-prebuilt'].dependsOn).toEqual(
        host === 'ios'
          ? ['sync-prebuilt', 'test-push', 'test-app-lock', 'test-crypto']
          : ['sync-prebuilt'],
      );
      expect(targets['test-push']?.dependsOn ?? []).toEqual([]);
      expect(targets['test-app-lock']?.dependsOn ?? []).toEqual([]);
      if (host === 'ios') {
        expect(targets['build-prebuilt'].options.command).toContain(
          '-sdk iphonesimulator',
        );
        expect(targets['build-prebuilt'].options.command).toContain(
          'CODE_SIGNING_ALLOWED=NO',
        );
      }
    },
  );

  it('gives Electron prebuilt E2E a verified shell path without a production build dependency', () => {
    const host = json('electron/project.json').targets['build-prebuilt'];
    expect(host.dependsOn).toEqual([
      'install',
      { projects: ['scripts'], target: 'verify-renderer' },
    ]);
    for (const name of ['full-prebuilt', 'smoke-prebuilt']) {
      const target = json('e2e/electron/project.json').targets[name];
      expect(target.dependsOn).toEqual([
        { projects: ['trinity-desktop'], target: 'build-prebuilt' },
      ]);
      expect(target.options.command).toMatch(
        /^node scripts\/web-bundle-manifest.mjs verify dist\/web-bundle-manifest.json electron\/www && node e2e\/support\/run-playwright.mts/,
      );
    }
  });
});
