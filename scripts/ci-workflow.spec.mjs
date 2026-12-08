/** The CI graph must fail closed and preserve diagnostics independently of suite success. */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { CODE_JOB_IDS } from './ci-classify.mjs';
import { workflow as loadWorkflow, workflows } from './workspace-sources.mjs';

const root = resolve(import.meta.dirname, '..');
const yaml = (path) => parse(readFileSync(resolve(root, path), 'utf8'));
const workflow = loadWorkflow('ci.yml');

/** The single step of every result job that reports split jobs under one required check. */
const RESULT_GATE_STEP = {
  name: 'Require every split job to succeed',
  env: { NEEDS: '${{ toJSON(needs) }}' },
  run: `echo "$NEEDS" | jq -r 'to_entries[] | "\\(.key) \\(.value.result)"'\necho "$NEEDS" | jq -e 'all(.[]; .result == "success")' > /dev/null\n`,
};
const diagnosticsUpload = (job) =>
  job.steps.find(
    (step) => step.uses === './.github/actions/upload-playwright-diagnostics',
  );

describe('CI execution contract', () => {
  it('classifies every PR and preserves the full code graph', () => {
    expect(workflow.on.pull_request?.['paths-ignore']).toBeUndefined();
    expect(workflow.jobs.classify.outputs.mode).toContain(
      'steps.classify.outputs.mode',
    );
    for (const id of CODE_JOB_IDS.filter((id) => id !== 'docs-gate')) {
      expect([workflow.jobs[id].needs].flat()).toContain('classify');
      expect(workflow.jobs[id].if).toContain('!cancelled()');
      expect(workflow.jobs[id].if).toContain(
        "needs.classify.outputs.mode != 'docs'",
      );
    }
    expect(workflow.jobs['android-e2e']).toBeUndefined();
  });

  it('runs the complete documentation gate for docs and code changes', () => {
    const job = workflow.jobs['docs-gate'];
    expect(job.if).toContain('!cancelled()');
    expect(job.if).toContain("github.event_name != 'schedule'");
    expect(job.steps.flatMap((step) => (step.run ? [step.run] : []))).toEqual([
      'pnpm format:check',
      'pnpm nx test scripts',
      'pnpm nx test docs-site',
      'pnpm nx run docs-site:check',
      'pnpm nx run docs-site:assemble',
      `echo 'started=true' >> "$GITHUB_OUTPUT"\npnpm nx run docs-site:e2e\n`,
    ]);
  });

  it('keeps docs-site Playwright traces when its suite ran', () => {
    // The docs suite is not a registry suite, so it uploads directly rather than through
    // the registry-validated diagnostics action, with the same artifact conventions.
    const steps = workflow.jobs['docs-gate'].steps;
    const run = steps.findIndex((step) => step.id === 'docs-e2e');
    const upload = steps[run + 1];
    expect(upload.uses).toMatch(/^actions\/upload-artifact@[0-9a-f]{40}$/);
    expect(upload.if).toBe(
      "${{ !cancelled() && steps.docs-e2e.outputs.started == 'true' }}",
    );
    expect(upload.with.path).toBe('dist/.playwright/docs-site/\n');
    expect(upload.with['include-hidden-files']).toBe(true);
    expect(upload.with['if-no-files-found']).toBe('error');
    expect(upload.with.name).toContain('docs-site');
  });

  it('uploads only started suites, including hidden output, after ordinary failures', () => {
    const uploads = Object.values(workflow.jobs)
      .flatMap((job) => job.steps ?? [])
      .filter(
        (step) =>
          step.uses === './.github/actions/upload-playwright-diagnostics',
      );
    expect(uploads.length).toBeGreaterThan(0);
    for (const step of uploads) {
      expect(step.if).toMatch(/!cancelled\(\).*outputs.started == 'true'/);
      expect(step.with.surface).toBeTruthy();
      expect(step.with['report-path']).toContain('dist/.playwright/');
    }
    const action = yaml(
      '.github/actions/upload-playwright-diagnostics/action.yml',
    );
    const upload = action.runs.steps.find((step) =>
      step.uses?.startsWith('actions/upload-artifact@'),
    );
    expect(upload.with['include-hidden-files']).toBe(true);
    expect(upload.with['if-no-files-found']).toBe('error');
    for (const field of [
      'github.run_id',
      'github.run_attempt',
      'github.sha',
      'github.job',
      'inputs.surface',
      'inputs.shard',
    ]) {
      expect(upload.with.name).toContain(field);
    }
  });

  it('uploads mobile diagnostics only after the identifier scrub succeeded', () => {
    const steps = workflow.jobs['mobile-e2e'].steps;
    const scrub = steps.find((step) => step.id === 'mobile-scrub');
    expect(scrub.if).toContain('!cancelled()');
    const upload = steps.find(
      (step) => step.uses === './.github/actions/upload-playwright-diagnostics',
    );
    expect(upload.if).toContain("steps.mobile-scrub.outcome == 'success'");
    expect(steps.indexOf(upload)).toBeGreaterThan(steps.indexOf(scrub));
  });

  it('waits for KVM udev completion and separates Appium and Gradle caches', () => {
    const steps = workflow.jobs['mobile-e2e'].steps;
    const kvm = steps.find(
      (step) => step.name === 'Grant emulator access to KVM',
    ).run;
    expect(kvm.indexOf('udevadm settle --timeout=30')).toBeGreaterThan(
      kvm.indexOf('udevadm trigger'),
    );
    expect(kvm.indexOf('test -r /dev/kvm')).toBeGreaterThan(
      kvm.indexOf('udevadm settle'),
    );
    const caches = steps.filter((step) =>
      step.uses?.startsWith('actions/cache/restore@'),
    );
    expect(
      caches.some(
        (step) =>
          step.with.path.includes('.gradle') &&
          !step.with.path.includes('.appium'),
      ),
    ).toBe(true);
    expect(
      caches.some(
        (step) =>
          step.with.path.includes('.appium') &&
          !step.with.path.includes('.gradle'),
      ),
    ).toBe(true);
  });
});

describe('split E2E jobs', () => {
  const jobs = workflow.jobs;

  it('shards the browser journeys across three jobs that do not wait for the renderer', () => {
    const job = jobs['browser-e2e'];
    expect([job.needs].flat()).toEqual(['classify']);
    expect(job.strategy['fail-fast']).toBe(false);
    expect(job.strategy.matrix.shard).toEqual([1, 2, 3]);
    expect(job.name).toContain('${{ matrix.shard }}');
    const browser = job.steps.find((step) => step.id === 'browser');
    expect(browser.env.TRINITY_E2E_SHARD).toBe('${{ matrix.shard }}/3');
    expect(browser.run).toContain('pnpm exec nx run trinity-e2e-browser:e2e');
    expect(diagnosticsUpload(job).with.shard).toBe('${{ matrix.shard }}');
    expect(job.steps.some((step) => step.id === 'prerequisites')).toBe(true);
  });

  it('runs the Storybook check without the renderer or the homeserver prerequisites', () => {
    const job = jobs.storybook;
    expect([job.needs].flat()).toEqual(['classify']);
    expect(job.steps.some((step) => step.id === 'prerequisites')).toBe(false);
    expect(job.steps.find((step) => step.id === 'storybook').run).toContain(
      'pnpm exec nx run trinity-e2e-components:storybook',
    );
  });

  it('keeps only the renderer-backed checks in the e2e job', () => {
    expect(jobs.e2e.steps.map((step) => step.id).filter(Boolean)).toEqual([
      'prerequisites',
      'renderer',
      'styling',
      'qr',
    ]);
  });

  it('reports the split E2E jobs under the required check name', () => {
    const gate = jobs['e2e-result'];
    expect(gate.name).toBe('E2E (Playwright + homeserver)');
    expect(gate.needs).toEqual([
      'classify',
      'e2e',
      'browser-e2e',
      'storybook',
      'mas-e2e',
      'tuwunel-oauth-e2e',
      'scrollbars-e2e',
      'calls-e2e',
      'native-crypto',
    ]);
    for (const id of [
      'e2e',
      'browser-e2e',
      'storybook',
      'mas-e2e',
      'tuwunel-oauth-e2e',
      'scrollbars-e2e',
      'calls-e2e',
    ]) {
      expect(jobs[id].name).not.toBe('E2E (Playwright + homeserver)');
    }
  });

  it('installs only Chromium for the browser shards and keeps WebKit elsewhere', () => {
    const install = (id) => {
      const steps = jobs[id].steps;
      const setup = steps.find(
        (step) => step.uses === './.github/actions/setup-playwright',
      );
      const prerequisites = steps.find((step) => step.id === 'prerequisites');
      return {
        setup: setup.with?.browsers,
        withDeps: setup.with?.['with-deps'],
        env: prerequisites?.env,
      };
    };
    // The ubuntu image ships Chrome's libraries, so only the Chromium shards skip --with-deps.
    expect(install('browser-e2e')).toEqual({
      setup: 'chromium',
      withDeps: 'false',
      env: {
        TRINITY_PLAYWRIGHT_BROWSERS: 'chromium',
        TRINITY_PLAYWRIGHT_WITH_DEPS: 'false',
      },
    });
    expect(install('e2e')).toEqual({
      setup: undefined,
      withDeps: undefined,
      env: undefined,
    });
    expect(
      jobs.storybook.steps.find(
        (step) => step.uses === './.github/actions/setup-playwright',
      ).with,
    ).toBeUndefined();
  });

  it('names each prerequisites artifact by job, and by shard in the matrix', () => {
    const name = (id) =>
      jobs[id].steps.find((step) => step.with?.path === 'dist/.ci/').with.name;
    expect(name('e2e')).toContain('${{ github.job }}');
    expect(name('browser-e2e')).toContain(
      '${{ github.job }}-${{ matrix.shard }}',
    );
  });
});

describe('QR sign-in journeys on Tuwunel OAuth', () => {
  const jobs = workflow.jobs;
  const job = jobs['tuwunel-oauth-e2e'];
  const browser = job.steps.find((candidate) => candidate.id === 'browser');

  it('runs on the same pull requests as the MAS journeys', () => {
    expect([job.needs].flat()).toEqual(['classify']);
    expect(job.if).toBe(jobs['mas-e2e'].if);
  });

  it('starts Tuwunel OAuth for every step and runs only the QR journeys', () => {
    // At job level, so the prerequisites step pulls this kind's images too.
    expect(job.env).toEqual({ TRINITY_E2E_HOMESERVER: 'tuwunel-oauth' });
    expect(browser.env).toEqual({
      TRINITY_E2E_SPEC: 'accounts/qr-sign-in.spec.mts',
    });
    expect(browser.run).toContain(
      '-- pnpm exec nx run trinity-e2e-browser:e2e\n',
    );
    expect(browser.run).toContain('--timeout-ms 1200000 --');
    expect(job['timeout-minutes']).toBeGreaterThan(0);
    expect(
      job.steps.some((candidate) => candidate.id === 'prerequisites'),
    ).toBe(true);
  });

  it('keeps its diagnostics apart from the other browser jobs', () => {
    expect(diagnosticsUpload(job).with.surface).toBe('browser-tuwunel-oauth');
    expect(
      job.steps.find((candidate) => candidate.with?.path === 'dist/.ci/').with
        .name,
    ).toContain('${{ github.job }}');
  });
});

describe('MAS sign-in journeys', () => {
  const jobs = workflow.jobs;
  const job = jobs['mas-e2e'];
  const gate = jobs['e2e-result'];
  const step = (id) => job.steps.find((candidate) => candidate.id === id);

  it('runs only when the classifier found sign-in changes in a pull request', () => {
    expect([job.needs].flat()).toEqual(['classify']);
    expect(jobs.classify.outputs.mas).toBe('${{ steps.mas.outputs.run }}');
    expect(job.if).toContain('!cancelled()');
    expect(job.if).toContain("github.event_name != 'schedule'");
    expect(job.if).toContain("needs.classify.outputs.mas == 'true'");
  });

  it('starts the MAS stack and runs only the MAS journeys, under the registered browser command', () => {
    const browser = step('browser');
    expect(browser.env.TRINITY_E2E_MAS).toBe('1');
    // The E2E registry pins this command line, so the spec is selected by environment,
    // as the shard is, and not by an argument.
    expect(browser.env.TRINITY_E2E_SPEC).toBe('accounts/mas-session.spec.mts');
    expect(browser.run).toContain(
      '-- pnpm exec nx run trinity-e2e-browser:e2e\n',
    );
    // The command budget covers setup of the stack and the build, not only the specs.
    expect(browser.run).toContain('--timeout-ms 1200000 --');
    expect(job['timeout-minutes']).toBeGreaterThan(0);
    expect(
      job.steps.some((candidate) => candidate.id === 'prerequisites'),
    ).toBe(true);
  });

  it('runs QR sign-in as a second invocation, with its own diagnostics', () => {
    const qr = step('qr');
    expect(qr.env).toEqual({
      TRINITY_E2E_MAS: '1',
      TRINITY_E2E_SPEC: 'accounts/qr-sign-in.spec.mts',
    });
    expect(qr.run).toContain('-- pnpm exec nx run trinity-e2e-browser:e2e\n');
    expect(qr.run).toContain('--timeout-ms 1200000 --');
    // A failed MAS session journey must not hide the QR results.
    expect(qr.if).toContain("steps.prerequisites.outcome == 'success'");
    const uploads = job.steps.filter(
      (candidate) =>
        candidate.uses === './.github/actions/upload-playwright-diagnostics',
    );
    expect(uploads.map((upload) => upload.with.surface)).toEqual([
      'browser-mas',
      'browser-mas-qr',
    ]);
    expect(uploads[1].if).toContain("steps.qr.outputs.started == 'true'");
  });

  it('leaves every other job off the MAS stack, but the Android MAS job', () => {
    for (const [id, other] of Object.entries(jobs)) {
      if (id === 'mas-e2e' || id === 'mobile-mas-e2e') continue;
      expect(JSON.stringify(other), id).not.toContain('TRINITY_E2E_MAS');
    }
  });

  it('keeps its diagnostics and prerequisites artifacts apart from the shards', () => {
    expect(diagnosticsUpload(job).with.surface).toBe('browser-mas');
    expect(diagnosticsUpload(job).with['report-path']).toBe(
      'dist/.playwright/trinity-e2e-browser/*/browser.canonical/**',
    );
    expect(
      job.steps.find((candidate) => candidate.with?.path === 'dist/.ci/').with
        .name,
    ).toContain('${{ github.job }}');
  });

  describe('required check', () => {
    const run = (overrides) => {
      expect(gate.needs).toContain('mas-e2e');
      const needs = Object.fromEntries(
        gate.needs.map((id) => [id, { result: overrides[id] ?? 'success' }]),
      );
      return spawnSync('bash', ['-e', '-c', gate.steps[0].run], {
        env: { ...process.env, NEEDS: JSON.stringify(needs) },
        encoding: 'utf8',
      });
    };

    it('passes when every job succeeded', () => {
      expect(run({}).status).toBe(0);
    });

    // Each is skipped by design when a pull request leaves the paths it checks alone.
    const pathFiltered = [
      'mas-e2e',
      'tuwunel-oauth-e2e',
      'scrollbars-e2e',
      'calls-e2e',
      'native-crypto',
    ];

    it.each(pathFiltered)('passes when only %s was skipped', (id) => {
      expect(run({ [id]: 'skipped' }).status).toBe(0);
    });

    it.each(
      pathFiltered.flatMap((id) => [
        [id, 'failure'],
        [id, 'cancelled'],
      ]),
    )('fails when %s ends in %s', (id, result) => {
      expect(run({ [id]: result }).status).not.toBe(0);
    });

    it('fails when any job that always runs did not succeed', () => {
      for (const id of gate.needs.filter(
        (need) => !pathFiltered.includes(need),
      )) {
        for (const result of ['skipped', 'failure', 'cancelled']) {
          expect(run({ [id]: result }).status, `${id} ${result}`).not.toBe(0);
        }
      }
    });

    it('still lists each job result in its log', () => {
      expect(run({ 'mas-e2e': 'skipped' }).stdout).toContain('mas-e2e skipped');
    });
  });

  describe('change detection', () => {
    const script = () =>
      jobs.classify.steps.find((candidate) => candidate.id === 'mas').run;
    const files = {
      'package.json':
        '{\n  "dependencies": {\n    "@matrix-org/matrix-sdk-crypto-wasm": "^18.4.0",\n    "matrix-js-sdk": "^43.0.0",\n    "rxjs": "^7.8.0"\n  }\n}\n',
      'pnpm-lock.yaml':
        "importers:\n  .:\n    dependencies:\n      matrix-js-sdk:\n        specifier: ^43.0.0\n        version: 43.0.0\n      rxjs:\n        specifier: ^7.8.0\n        version: 7.8.0\npackages:\n  '@matrix-org/matrix-sdk-crypto-wasm@18.9.0':\n    resolution: {integrity: sha512-w}\n  matrix-js-sdk@43.0.0:\n    resolution: {integrity: sha512-m}\n  rxjs@7.8.0:\n    resolution: {integrity: sha512-a}\n",
      'pnpm-workspace.yaml':
        'patchedDependencies:\n  matrix-js-sdk@43.0.0: patches/matrix-js-sdk@43.0.0.patch\n  pagefind@1.5.2: patches/pagefind@1.5.2.patch\n',
      'libs/data-access/media/src/index.ts': 'export {};\n',
    };
    const git = {
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
    };
    let repo;
    let base;
    const sh = (...args) =>
      execFileSync('git', ['-C', repo, ...args], {
        encoding: 'utf8',
        env: {
          ...process.env,
          ...git,
          GIT_AUTHOR_NAME: 'test',
          GIT_AUTHOR_EMAIL: 'test@example.invalid',
          GIT_COMMITTER_NAME: 'test',
          GIT_COMMITTER_EMAIL: 'test@example.invalid',
        },
      });
    const write = (changes) => {
      for (const [path, content] of Object.entries(changes)) {
        mkdirSync(dirname(join(repo, path)), { recursive: true });
        writeFileSync(join(repo, path), content);
      }
    };
    /** Runs the classifier's `mas` step in the repo; `output` is what it wrote to GITHUB_OUTPUT. */
    const runStep = (event, baseSha) => {
      const output = join(repo, '.output');
      writeFileSync(output, '');
      const result = spawnSync('bash', ['-e', '-c', script()], {
        cwd: repo,
        env: {
          ...process.env,
          ...git,
          BASE: baseSha,
          GITHUB_EVENT_NAME: event,
          GITHUB_OUTPUT: output,
        },
        encoding: 'utf8',
      });
      return { result, output: readFileSync(output, 'utf8').trim() };
    };
    /** The `run` output of the classifier's `mas` step for a change on top of the base. */
    const detect = (changes, event = 'pull_request') => {
      write(changes);
      sh('add', '-A');
      sh('commit', '-m', 'change');
      const { result, output } = runStep(
        event,
        event === 'pull_request' ? base : '',
      );
      expect(result.status, result.stderr).toBe(0);
      return output;
    };
    const replaceIn = (path, from, to) => ({
      [path]: files[path].replace(from, to),
    });

    beforeAll(() => {
      repo = mkdtempSync(join(tmpdir(), 'trinity-mas-detect-'));
      sh('init', '-q', '-b', 'main');
      write(files);
      sh('add', '-A');
      sh('commit', '-q', '-m', 'base');
      base = sh('rev-parse', 'HEAD').trim();
    });
    afterEach(() => {
      sh('reset', '-q', '--hard', base);
      sh('clean', '-q', '-fd');
    });
    afterAll(() => rmSync(repo, { recursive: true, force: true }));

    it.each([
      'libs/data-access/auth/src/lib/auth.service.ts',
      'libs/data-access/matrix-client/src/lib/matrix-client.service.ts',
      'libs/data-access/accounts/src/lib/account-session.ts',
      'libs/feature/auth/src/lib/sso-callback/sso-callback.page.ts',
      'libs/platform-native/src/lib/session-storage.service.ts',
      'libs/platform-native/src/lib/secure-storage.service.ts',
      'libs/util/matrix/src/lib/session.model.ts',
      'libs/application/runtime/src/lib/composition/application-capability.providers.ts',
      'patches/matrix-js-sdk@43.0.1.patch',
      'e2e/support/homeserver/mas/mas.yaml',
      'e2e/browser/journeys/accounts/mas-session.spec.mts',
      'e2e/browser/support/mas.mts',
      'e2e/support/homeserver/Caddyfile',
      'e2e/support/homeserver/start.mjs',
      'e2e/support/homeserver/stop.mjs',
      'e2e/support/homeserver/constants.mjs',
      'e2e/support/homeserver/kind.mts',
      'e2e/support/homeserver/paths.mjs',
      'e2e/browser/journeys/accounts/qr-sign-in.spec.mts',
      'e2e/browser/support/qr-existing-device.mts',
      'e2e/support/qr-camera.mts',
      'e2e/support/homeserver/tuwunel-oauth/tuwunel.toml',
      'libs/data-access/auth/src/lib/qr-sign-in/qr-sign-in.adapter.ts',
      'libs/native/crypto-backend/package.json',
      'libs/feature/settings/src/lib/devices/link-device/link-device.component.ts',
      'libs/data-access/trust/src/lib/trust-devices.service.ts',
      'libs/feature/settings/src/lib/devices/devices-section.component.html',
    ])('runs the journeys when a pull request changes %s', (path) => {
      expect(detect({ [path]: 'changed\n' })).toBe('run=true');
    });

    it.each([
      'libs/data-access/media/src/index.ts',
      'libs/data-access/accounts-archive/src/index.ts',
      'libs/feature/rooms/src/index.ts',
      'libs/feature/settings/src/lib/devices/device-row.component.ts',
      'patches/pagefind@1.5.3.patch',
      'e2e/support/homeserver/synapse/adapter.mjs',
      'e2e/support/homeserver/lease.mts',
      'e2e/support/homeserver/start.mjs.bak',
      'libs/platform-native/src/lib/file-save.service.ts',
      'libs/util/matrix/src/lib/message-view.ts',
      'libs/util/matrix/src/lib/message-html.ts',
      'libs/util/matrix/src/lib/markdown-render.ts',
      'e2e/support/homeserver/Caddyfile.mas',
      'e2e/browser/journeys/accounts/oidc-login.spec.mts',
      'apps/trinity/src/main.ts',
    ])('skips the journeys when a pull request changes only %s', (path) => {
      expect(detect({ [path]: 'changed\n' })).toBe('run=false');
    });

    it.each([
      ['package.json', '"^43.0.0"', '"^43.1.0"'],
      ['pnpm-lock.yaml', 'matrix-js-sdk@43.0.0:', 'matrix-js-sdk@43.1.0:'],
      ['pnpm-workspace.yaml', 'matrix-js-sdk@43.0.0', 'matrix-js-sdk@43.1.0'],
      ['package.json', '"^18.4.0"', '"^18.5.0"'],
      [
        'pnpm-lock.yaml',
        'matrix-sdk-crypto-wasm@18.9.0',
        'matrix-sdk-crypto-wasm@18.9.1',
      ],
    ])(
      'runs the journeys when %s changes the matrix-js-sdk or crypto-wasm line (%s)',
      (path, from, to) => {
        expect(detect(replaceIn(path, from, to))).toBe('run=true');
      },
    );

    it.each([
      ['package.json', '"^7.8.0"', '"^7.9.0"'],
      ['pnpm-lock.yaml', 'version: 7.8.0', 'version: 7.9.0'],
      ['pnpm-workspace.yaml', 'pagefind@1.5.2', 'pagefind@1.5.3'],
    ])(
      'skips the journeys when %s changes another dependency',
      (path, from, to) => {
        expect(detect(replaceIn(path, from, to))).toBe('run=false');
      },
    );

    it('fails, rather than answering false, when a pull request has no base', () => {
      const { result, output } = runStep('pull_request', '');
      expect(result.status).not.toBe(0);
      expect(String(result.stderr)).toContain('pull request has no base sha');
      expect(output).toBe('');
    });

    it('leaves pushes to the nightly run', () => {
      expect(
        detect({ 'libs/data-access/auth/src/index.ts': 'changed\n' }, 'push'),
      ).toBe('run=false');
    });
  });
});

describe('Call journey', () => {
  const jobs = workflow.jobs;
  const job = jobs['calls-e2e'];
  const browser = job.steps.find((candidate) => candidate.id === 'browser');

  it('runs only when the classifier found call changes in a pull request', () => {
    expect([job.needs].flat()).toEqual(['classify']);
    expect(jobs.classify.outputs.calls).toBe('${{ steps.calls.outputs.run }}');
    expect(job.if).toContain('!cancelled()');
    expect(job.if).toContain("github.event_name != 'schedule'");
    expect(job.if).toContain("needs.classify.outputs.calls == 'true'");
    expect(jobs['e2e-result'].needs).toContain('calls-e2e');
  });

  it('starts the call stack on Synapse for every step and runs only the call journey', () => {
    // At job level, so the prerequisites step pulls LiveKit and lk-jwt-service too.
    expect(job.env).toEqual({
      TRINITY_E2E_HOMESERVER: 'synapse',
      TRINITY_E2E_CALLS: '1',
    });
    expect(browser.env).toEqual({
      TRINITY_E2E_SPEC: 'conversations/call.spec.mts',
    });
    expect(browser.run).toContain(
      '-- pnpm exec nx run trinity-e2e-browser:e2e\n',
    );
    expect(browser.run).toContain('--timeout-ms 1200000 --');
    expect(job['timeout-minutes']).toBeGreaterThan(0);
    expect(
      job.steps.some((candidate) => candidate.id === 'prerequisites'),
    ).toBe(true);
  });

  it('leaves every other job off the call stack', () => {
    for (const [id, other] of Object.entries(jobs)) {
      if (id === 'calls-e2e') continue;
      expect(JSON.stringify(other), id).not.toContain('TRINITY_E2E_CALLS');
    }
  });

  it('keeps its diagnostics and prerequisites artifacts apart', () => {
    expect(diagnosticsUpload(job).with.surface).toBe('browser-calls');
    expect(diagnosticsUpload(job).with['report-path']).toBe(
      'dist/.playwright/trinity-e2e-browser/*/browser.canonical/**',
    );
    expect(
      job.steps.find((candidate) => candidate.with?.path === 'dist/.ci/').with
        .name,
    ).toContain('${{ github.job }}');
  });

  describe('change detection', () => {
    const detect = (path, content = 'changed\n', event = 'pull_request') => {
      const repo = mkdtempSync(join(tmpdir(), 'trinity-calls-detect-'));
      try {
        const git = (...args) =>
          execFileSync('git', ['-C', repo, ...args], {
            encoding: 'utf8',
            env: {
              ...process.env,
              GIT_CONFIG_GLOBAL: '/dev/null',
              GIT_CONFIG_SYSTEM: '/dev/null',
              GIT_AUTHOR_NAME: 'test',
              GIT_AUTHOR_EMAIL: 'test@example.invalid',
              GIT_COMMITTER_NAME: 'test',
              GIT_COMMITTER_EMAIL: 'test@example.invalid',
            },
          });
        git('init', '-q', '-b', 'main');
        git('commit', '-q', '--allow-empty', '-m', 'base');
        const base = git('rev-parse', 'HEAD').trim();
        mkdirSync(dirname(join(repo, path)), { recursive: true });
        writeFileSync(join(repo, path), content);
        git('add', '-A');
        git('commit', '-q', '-m', 'change');
        const output = join(repo, '.output');
        const result = spawnSync(
          'bash',
          [
            '-e',
            '-c',
            jobs.classify.steps.find(({ id }) => id === 'calls').run,
          ],
          {
            cwd: repo,
            env: {
              ...process.env,
              BASE: event === 'pull_request' ? base : '',
              GITHUB_EVENT_NAME: event,
              GITHUB_OUTPUT: output,
            },
            encoding: 'utf8',
          },
        );
        expect(result.status, result.stderr).toBe(0);
        return readFileSync(output, 'utf8').trim();
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    };

    it.each([
      'libs/data-access/calls/src/lib/call.service.ts',
      'libs/application/runtime/src/lib/application-root/call-host/call-host.component.html',
      'libs/application/runtime/src/lib/application-root/call-ring/call-ring.component.ts',
      'libs/feature/rooms/src/lib/call-card/call-card.component.ts',
      'libs/feature/rooms/src/lib/room-call/call-stage.directive.ts',
      'libs/util/matrix/src/lib/call-ring-event.ts',
      'libs/util/matrix/src/lib/call-participants.ts',
      'apps/trinity/src/element-call/config.json',
      'e2e/support/homeserver/calls/livekit.yaml',
      'e2e/support/homeserver/Caddyfile',
      'e2e/support/homeserver/start.mjs',
      'e2e/support/homeserver/stop.mjs',
      'e2e/support/homeserver/kind.mts',
      'e2e/support/homeserver/synapse/adapter.mjs',
      'e2e/browser/journeys/conversations/call.spec.mts',
      'e2e/support/homeserver/docker-compose.yml',
      'e2e/support/session.mts',
      'e2e/support/app.mts',
      'e2e/support/account.mts',
      'e2e/support/message-composer.mts',
      'libs/feature/rooms/src/lib/room-header/room-header.component.html',
      'libs/feature/rooms/src/lib/channel-sidebar/sidebar-room-list/sidebar-room-row/sidebar-room-row.component.html',
    ])('runs the journey when a pull request changes %s', (path) => {
      expect(detect(path)).toBe('run=true');
    });

    it.each([
      'libs/data-access/media/src/index.ts',
      'libs/feature/rooms/src/lib/message-row/message-row.component.ts',
      'libs/util/matrix/src/lib/message-view.ts',
      'libs/application/runtime/src/lib/application-root/title-bar/title-bar.component.ts',
      'e2e/support/homeserver/lease.mts',
      'e2e/support/sessions.mts',
      'libs/feature/rooms/src/lib/channel-sidebar/sidebar-room-list/sidebar-room-list.component.ts',
      'e2e/browser/journeys/conversations/voice-message.spec.mts',
    ])('skips the journey when a pull request changes only %s', (path) => {
      expect(detect(path)).toBe('run=false');
    });

    it.each([
      [
        'package.json',
        'true',
        '"@element-hq/element-call-embedded": "0.28.3"\n',
      ],
      [
        'pnpm-lock.yaml',
        'true',
        "'@element-hq/element-call-embedded@0.28.3':\n",
      ],
      ['package.json', 'false', '"rxjs": "^7.8.0"\n'],
    ])(
      'answers for a manifest change to %s: run=%s',
      (path, expected, content) => {
        expect(detect(path, content)).toBe(`run=${expected}`);
      },
    );

    it('leaves pushes to the nightly run', () => {
      expect(
        detect('libs/data-access/calls/src/index.ts', 'changed\n', 'push'),
      ).toBe('run=false');
    });
  });
});

describe('Android E2E split', () => {
  const MAS_SPEC = './specs/mas-native-tokens.e2e.mts';
  const job = workflow.jobs['mobile-e2e'];
  const steps = job.steps;
  const specsOf = ({ specs }) => specs.split(',').map((spec) => spec.trim());

  it('splits every Android spec file across two disjoint shards', () => {
    const include = job.strategy.matrix.include;
    expect(job.strategy['fail-fast']).toBe(false);
    expect(include.map(({ shard }) => shard)).toEqual([1, 2]);
    const selected = include.flatMap(specsOf);
    const files = readdirSync(resolve(root, 'e2e/mobile/specs'))
      .filter((file) => file.endsWith('.e2e.mts'))
      .map((file) => `./specs/${file}`)
      .filter((file) => file !== MAS_SPEC);
    expect([...selected].sort()).toEqual(files.sort());
    expect(new Set(selected).size).toBe(selected.length);
    for (const entry of include)
      expect(specsOf(entry).length).toBeGreaterThan(0);
  });

  it('runs the MAS spec alone, on the same steps, in a non-blocking job', () => {
    const mas = workflow.jobs['mobile-mas-e2e'];
    expect(mas.strategy.matrix.include).toEqual([
      { shard: 'mas', specs: MAS_SPEC },
    ]);
    expect(mas.steps).toEqual(steps);
    expect(mas.env).toEqual({ ...job.env, TRINITY_E2E_MAS: '1' });
    expect(mas.if).toContain("needs.classify.outputs.android-mas == 'true'");
    expect(mas['continue-on-error']).toBe(true);
    expect(mas.name).toContain('${{ matrix.shard }}');
    // No result job may need it: a failure reports on its own and blocks nothing.
    for (const other of Object.values(workflow.jobs)) {
      expect([other.needs].flat()).not.toContain('mobile-mas-e2e');
    }
  });

  it.each([
    ['libs/platform-native/src/lib/native-token-bridge.service.ts', 'true'],
    ['libs/native/capacitor-push/android/build.gradle', 'true'],
    ['libs/native/capacitor-crypto/android/build.gradle', 'true'],
    ['e2e/mobile/specs/mas-native-tokens.e2e.mts', 'true'],
    ['e2e/mobile/run.mts', 'true'],
    ['capacitor.config.ts', 'true'],
    ['android/app/build.gradle', 'true'],
    ['android/variables.gradle', 'true'],
    ['package.json', 'true', '"@capacitor/android": "^8.1.0"\n'],
    ['libs/native/capacitor-app-lock/android/build.gradle', 'true'],
    ['libs/native/capacitor-app-lock/src/lib/secure-storage.plugin.ts', 'true'],
    ['pnpm-lock.yaml', 'true', "'@capacitor/core@8.1.0':\n"],
    ['package.json', 'false', '"rxjs": "^7.8.0"\n'],
    ['libs/data-access/media/src/index.ts', 'false'],
    ['e2e/mobile/specs/smoke.e2e.mts', 'false'],
  ])(
    'the classifier answers for a change to %s: run=%s',
    (path, expected, content = 'changed\n') => {
      const repo = mkdtempSync(join(tmpdir(), 'trinity-android-mas-detect-'));
      try {
        const git = (...args) =>
          execFileSync('git', ['-C', repo, ...args], {
            encoding: 'utf8',
            env: {
              ...process.env,
              GIT_CONFIG_GLOBAL: '/dev/null',
              GIT_CONFIG_SYSTEM: '/dev/null',
              GIT_AUTHOR_NAME: 'test',
              GIT_AUTHOR_EMAIL: 'test@example.invalid',
              GIT_COMMITTER_NAME: 'test',
              GIT_COMMITTER_EMAIL: 'test@example.invalid',
            },
          });
        git('init', '-q', '-b', 'main');
        git('commit', '-q', '--allow-empty', '-m', 'base');
        const base = git('rev-parse', 'HEAD').trim();
        mkdirSync(dirname(join(repo, path)), { recursive: true });
        writeFileSync(join(repo, path), content);
        git('add', '-A');
        git('commit', '-q', '-m', 'change');
        const output = join(repo, '.output');
        const result = spawnSync(
          'bash',
          [
            '-e',
            '-c',
            workflow.jobs.classify.steps.find(({ id }) => id === 'android-mas')
              .run,
          ],
          {
            cwd: repo,
            env: {
              ...process.env,
              BASE: base,
              MAS: 'false',
              GITHUB_EVENT_NAME: 'pull_request',
              GITHUB_OUTPUT: output,
            },
            encoding: 'utf8',
          },
        );
        expect(result.status, result.stderr).toBe(0);
        expect(readFileSync(output, 'utf8').trim()).toBe(`run=${expected}`);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    },
  );

  it('selects the shard specs and names the artifact by shard', () => {
    const emulator = steps.find((step) => step.id === 'mobile');
    expect(emulator.env.TRINITY_MOBILE_SPECS).toBe('${{ matrix.specs }}');
    expect(job.name).toContain('${{ matrix.shard }}');
    expect(diagnosticsUpload(job).with.shard).toBe('${{ matrix.shard }}');
  });

  it('builds the app while the emulator boots and starts the suite only after the build', () => {
    const build = steps.find((step) => step.id === 'android-prebuild');
    const pull = steps.find((step) => step.id === 'homeserver-pull');
    const emulator = steps.find((step) => step.id === 'mobile');
    expect(build.background).toBe(true);
    expect(build['timeout-minutes']).toBeGreaterThan(0);
    expect(build.run).toContain('pnpm android:build:prebuilt');
    expect(build.run).toContain('assembleSecondaryDebug');
    expect(build.run).toContain('> dist/.ci/android-prebuild.status');
    expect(pull.background).toBe(true);
    expect(pull['continue-on-error']).toBe(true);
    expect(steps.indexOf(build)).toBeLessThan(steps.indexOf(emulator));
    expect(steps.indexOf(pull)).toBeLessThan(steps.indexOf(emulator));
    const lines = emulator.with.script.trim().split('\n');
    const waitLine = lines.findIndex((line) =>
      /^timeout \d+ sh -c '/.test(line),
    );
    expect(waitLine).toBeGreaterThanOrEqual(0);
    expect(lines[waitLine]).toContain('dist/.ci/android-prebuild.status');
    expect(lines[waitLine + 1]).toBe(`echo 'started=true' >> "$GITHUB_OUTPUT"`);
    const wait = steps[steps.indexOf(emulator) + 1];
    expect(wait.wait).toEqual(['android-prebuild', 'homeserver-pull']);
  });

  it('reports both Android jobs and the release builds under the required check name', () => {
    const gate = workflow.jobs['mobile-e2e-result'];
    expect(gate.name).toBe('Mobile E2E (Android)');
    expect(gate.needs).toEqual(['classify', 'mobile-e2e', 'android-release']);
    expect(gate.steps).toEqual([RESULT_GATE_STEP]);
    expect(job.name).not.toBe('Mobile E2E (Android)');
  });
});

describe('Unit test selection', () => {
  it('re-runs every Vitest project when the shared Vitest setup changes', () => {
    const nx = JSON.parse(readFileSync(resolve(root, 'nx.json'), 'utf8'));
    expect(nx.targetDefaults.test.inputs).toEqual([
      'default',
      '^production',
      '{workspaceRoot}/vite.base.config.ts',
      '{workspaceRoot}/test-setup.base.ts',
    ]);
  });

  it('tests the projects whose specs read files outside their own graph', () => {
    // These specs grep or read other projects' files with no import edge, so only their
    // declared test inputs make `nx affected` pick them up.
    const affected = (file) =>
      JSON.parse(
        execFileSync(
          'pnpm',
          [
            'exec',
            'nx',
            'show',
            'projects',
            '--affected',
            `--files=${file}`,
            '--json',
          ],
          { cwd: root, encoding: 'utf8' },
        ),
      );
    for (const file of [
      'libs/feature/rooms/src/lib/rooms/rooms.page.html',
      'libs/feature/rooms/src/lib/rooms/rooms.component.ts',
    ]) {
      expect(affected(file), file).toEqual(
        expect.arrayContaining([
          'components-foundations',
          'application-runtime',
        ]),
      );
    }
    expect(affected('apps/trinity/src/global.scss')).toContain(
      'application-runtime',
    );
  });

  const runs = (id) =>
    workflow.jobs[id].steps.flatMap((step) => (step.run ? [step.run] : []));
  const unit = () =>
    workflow.jobs.test.steps.find((step) => step.id === 'unit');

  it('type-checks every project in Lint & format, not in Unit tests', () => {
    expect(workflow.jobs.quality.name).toBe('Lint & format');
    expect(runs('quality')).toContain('pnpm exec nx run-many -t typecheck');
    expect(runs('test').join('\n')).not.toContain('typecheck');
  });

  it('tests affected projects against the pull request base and everything otherwise', () => {
    expect(workflow.jobs.test.name).toBe('Unit tests');
    expect(workflow.jobs.test.steps[0].with['fetch-depth']).toBe(0);
    const step = unit();
    expect(step.env.BASE).toBe('${{ github.event.pull_request.base.sha }}');
    expect(step.run).toContain(
      'if [ "$GITHUB_EVENT_NAME" != pull_request ]; then\n  pnpm test\n',
    );
    expect(step.run).toContain(
      'pnpm nx affected -t test --base="$BASE" --head=HEAD',
    );
  });

  it('lists changed paths unquoted and without rename detection', () => {
    // A root file moved into a subdirectory must still list its old root path, and
    // non-ASCII paths must not come back quoted, or the root-level guard misses them.
    expect(unit().run).toContain(
      'git -c core.quotePath=false diff --no-renames --name-only "$BASE...HEAD"',
    );
  });

  it('tests every project when a root-level or workflow file changes', () => {
    const pattern = new RegExp(
      unit().run.match(/grep -E '([^']+)' > \/dev\/null/)[1],
    );
    for (const path of [
      'vite.base.config.ts',
      'test-setup.base.ts',
      '.nvmrc',
      'package.json',
      'pnpm-lock.yaml',
      '.github/actions/setup/action.yml',
      '.github/workflows/ci.yml',
    ]) {
      expect(pattern.test(path), path).toBe(true);
    }
    for (const path of [
      'libs/feature/rooms/src/index.ts',
      'apps/trinity/vite.config.ts',
      'scripts/ci-classify.mjs',
      'e2e/browser/playwright.config.mts',
    ]) {
      expect(pattern.test(path), path).toBe(false);
    }
  });
});

describe('iOS nightly E2E workflow', () => {
  const ios = loadWorkflow('e2e-ios-nightly.yml');
  const steps = ios.jobs.ios.steps;

  it('runs the iOS suite on macOS against native Synapse', () => {
    expect(ios.on).toHaveProperty('workflow_dispatch');
    expect(ios.env).toMatchObject({
      TRINITY_E2E_HOMESERVER: 'synapse',
      TRINITY_E2E_HOMESERVER_RUNTIME: 'native',
    });
    expect(ios.jobs.ios['runs-on']).toBe('xcode-27');
    expect(ios.jobs.ios['timeout-minutes']).toBe(115);
    const mobile = steps.find((step) => step.id === 'mobile');
    expect(mobile.run).toContain('pnpm e2e:mobile:ios');
    // Above the suite's own 80-minute limit, so that fires first and names the suite.
    expect(mobile.run).toContain('--timeout-ms 5100000 --');
    expect(mobile.env.TRINITY_E2E_PREBUILT_WWW).toBe('1');
  });

  it('uploads iOS diagnostics only after the identifier scrub succeeded', () => {
    const scrub = steps.find((step) => step.id === 'mobile-scrub');
    expect(scrub.if).toContain('!cancelled()');
    const upload = steps.find(
      (step) => step.uses === './.github/actions/upload-playwright-diagnostics',
    );
    expect(upload.if).toContain("steps.mobile-scrub.outcome == 'success'");
    expect(upload.with['report-path']).toBe(
      'dist/.playwright/trinity-e2e-mobile/*/mobile.ios/**',
    );
    expect(steps.indexOf(upload)).toBeGreaterThan(steps.indexOf(scrub));
  });

  it('runs nightly and on demand, with no push trigger left from the draft', () => {
    expect(ios.on.schedule).toEqual([{ cron: '13 4 * * *' }]);
    expect(ios.on).toHaveProperty('workflow_dispatch');
    expect(ios.on).not.toHaveProperty('push');
    expect(
      steps.find((step) => step.id === 'mobile').env.TRINITY_MOBILE_SPECS,
    ).toBe('${{ inputs.specs }}');
  });

  it('installs Dex before the suite, so the native homeserver offers SSO', () => {
    const dex = steps.find((step) => step.name === 'Install Dex');
    expect(dex.run).toContain('brew install dexidp');
    expect(dex.run).toContain('dex version');
    expect(dex.env.HOMEBREW_NO_AUTO_UPDATE).toBe('1');
    expect(steps.indexOf(dex)).toBeLessThan(
      steps.findIndex((step) => step.id === 'mobile'),
    );
  });

  it('caches WebDriverAgent per Xcode and driver pin, apart from pip, Appium and Caddy', () => {
    const caches = steps.filter((step) =>
      step.uses?.startsWith('actions/cache@'),
    );
    const byPath = (fragment) =>
      caches.filter((step) => step.with.path.includes(fragment));
    const [wda] = byPath('dist/ios-wda');
    expect(wda.with.key).toContain('steps.toolchain.outputs.xcode');
    expect(wda.with.key).toContain("hashFiles('scripts/setup-appium.mjs')");
    expect(byPath('Library/Caches/pip')[0].with.key).toContain(
      "hashFiles('e2e/support/homeserver/native.mts')",
    );
    expect(byPath('.appium')).toHaveLength(1);
    expect(byPath('trinity-caddy')[0].with.key).toContain('env.CADDY_VERSION');
    expect(caches).toHaveLength(4);
  });
});

describe('TestFlight upload workflow', () => {
  const FILE = 'testflight.yml';
  const SECRETS = [
    'GOOGLE_SERVICE_INFO_PLIST',
    'ASC_KEY_ID',
    'ASC_ISSUER_ID',
    'ASC_KEY_P8',
    'APPLE_TEAM_ID',
  ];
  const testflight = () => loadWorkflow(FILE);
  const build = () => testflight().jobs.renderer;
  const upload = () => testflight().jobs.testflight;
  const step = (job, key, value = key) =>
    job.steps.find((candidate) =>
      key === 'name' ? candidate.name === value : candidate.id === value,
    );
  const bash = (script, options) =>
    spawnSync(
      'bash',
      ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script],
      { encoding: 'utf8', ...options },
    );
  const inTempDir = (action) => {
    const dir = mkdtempSync(join(tmpdir(), 'testflight-'));
    try {
      return action(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('runs only when dispatched by hand', () => {
    const { on } = testflight();
    expect(Object.keys(on)).toEqual(['workflow_dispatch']);
    expect(on.workflow_dispatch.inputs.tag).toMatchObject({
      required: true,
      type: 'string',
    });
  });

  it('builds the tagged commit the first job verified, in both jobs', () => {
    const checkout = (job) =>
      job.steps.find((s) => s.uses?.startsWith('actions/checkout@')).with;
    expect(checkout(build()).ref).toBe(
      'refs/tags/${{ steps.tag.outputs.tag }}',
    );
    expect(checkout(upload()).ref).toBe('${{ needs.renderer.outputs.sha }}');
    expect(build().outputs.sha).toBe('${{ steps.commit.outputs.sha }}');
    expect(upload().needs).toContain('renderer');
  });

  it('builds without an environment or secret, then signs in release-mobile', () => {
    const { jobs, permissions, concurrency } = testflight();
    expect(Object.keys(jobs)).toEqual([
      'renderer',
      'native-crypto',
      'testflight',
    ]);
    expect(build().environment).toBeUndefined();
    expect(JSON.stringify(build())).not.toContain('secrets.');
    expect(upload().environment).toBe('release-mobile');
    expect(upload().needs).toEqual(['renderer', 'native-crypto']);
    expect(
      upload().steps.find(({ name }) => name === 'Archive').env,
    ).toMatchObject({ TRINITY_NATIVE_CRYPTO: '1' });
    expect(upload()['runs-on']).toBe('xcode-27');
    expect(permissions).toEqual({ contents: 'read' });
    expect(concurrency['cancel-in-progress']).toBe(false);
    for (const job of Object.values(jobs)) {
      expect(job['timeout-minutes']).toBeGreaterThan(0);
      const checkout = job.steps.find((s) =>
        s.uses?.startsWith('actions/checkout@'),
      );
      expect(checkout.with['persist-credentials']).toBe(false);
      for (const { uses } of job.steps.filter((s) => s.uses)) {
        expect(uses).toMatch(/^(\.\/|[\w./-]+@[0-9a-f]{40}$)/);
      }
    }
  });

  it('bundles the release notes in the production renderer build', () => {
    const renderer = build().steps.find((s) =>
      s.run?.includes('nx build trinity'),
    );
    expect(renderer.run).toContain('--configuration=production');
    expect(renderer.env.TRINITY_RELEASE_NOTES).toBe('required');
    expect(renderer.env.GITHUB_TOKEN).toBe('${{ github.token }}');
  });

  it('runs no Nx next to the key, and writes the key only after the sync and the checks', () => {
    const steps = upload().steps;
    const runs = steps.map((s) => s.run ?? '');
    const at = (text) => runs.findIndex((r) => r.includes(text));
    expect(at('install --frozen-lockfile --ignore-scripts')).toBeGreaterThan(
      -1,
    );
    expect(runs.join('\n')).not.toMatch(/\bnx\b/);
    expect(steps.map((s) => s.uses ?? '').join('\n')).not.toContain(
      'upload-artifact',
    );
    // The commands of trinity-ios:sync-prebuilt, in its order.
    const target = JSON.parse(
      readFileSync(resolve(root, 'ios/project.json'), 'utf8'),
    ).targets['sync-prebuilt'].options.commands;
    const sync = steps.findIndex((s) =>
      target.every((command) => s.run?.includes(command)),
    );
    expect(sync).toBeGreaterThan(-1);
    const positions = target.map((command) => steps[sync].run.indexOf(command));
    expect(positions).toEqual([...positions].sort((x, y) => x - y));
    const key = steps.findIndex(
      (s) => s.run?.includes('"$ASC_KEY_PATH"') && s.run.includes('base64'),
    );
    expect(key).toBeGreaterThan(sync);
    expect(steps[key + 1].name).toBe('Archive');
  });

  it('keeps the renderer artifact for as long as a reviewer may take to approve', () => {
    const artifact = build().steps.find((s) =>
      s.uses?.startsWith('actions/upload-artifact@'),
    );
    expect(artifact.with['retention-days']).toBe(30);
  });

  it('reads secrets only through the signing job step env, never inside a script', () => {
    const workflow = testflight();
    const withoutStepEnv = {
      ...workflow,
      jobs: Object.fromEntries(
        Object.entries(workflow.jobs).map(([id, job]) => [
          id,
          { ...job, steps: job.steps.map(({ env: _env, ...s }) => s) },
        ]),
      ),
    };
    expect(JSON.stringify(withoutStepEnv)).not.toContain('secrets.');
    for (const { run = '' } of upload().steps) {
      expect(run).not.toContain('${{ secrets.');
      expect(run).not.toMatch(/set -\w*x/);
    }
    // The dispatch input and every other expression reach scripts through env.
    for (const job of Object.values(workflow.jobs)) {
      for (const { run = '' } of job.steps) expect(run).not.toContain('${{');
    }
    const tag = build().steps.find((s) => s.id === 'tag');
    expect(tag.env.TAG).toBe('${{ inputs.tag }}');
    const read = JSON.stringify(upload().steps.map((s) => s.env ?? {}));
    for (const name of SECRETS) expect(read).toContain(`secrets.${name}`);
  });

  it('keeps the runner context out of workflow and job env, where it is not allowed', () => {
    const workflow = testflight();
    expect(JSON.stringify(workflow.env ?? {})).not.toContain('runner.');
    for (const job of Object.values(workflow.jobs)) {
      expect(JSON.stringify(job.env ?? {})).not.toContain('runner.');
    }
  });

  it('is the only workflow that reads the mobile secrets', () => {
    // APPLE_TEAM_ID is also a `release` environment secret that release.yml reads.
    for (const file of workflows().filter((name) => name !== FILE)) {
      const text = readFileSync(
        resolve(root, '.github/workflows', file),
        'utf8',
      );
      for (const name of SECRETS.filter((n) => n !== 'APPLE_TEAM_ID')) {
        expect(text, `${file} ${name}`).not.toContain(name);
      }
    }
  });

  it('sets the file paths from RUNNER_TEMP first, and removes the files even when the upload fails', () => {
    const [first] = upload().steps;
    expect(first.run).toContain('$RUNNER_TEMP/AuthKey.p8');
    expect(first.run).toContain('$GITHUB_ENV');
    expect(first.run).toContain('ASC_KEY_PATH=');
    expect(first.run).toContain('PLIST_PATH=');
    const last = upload().steps.at(-1);
    expect(last.if).toBe('always()');
    expect(last.run).toContain('$ASC_KEY_PATH');
    expect(last.run).toContain('$PLIST_PATH');
  });

  it('names every missing secret and fails, without printing a value', () => {
    const check = step(upload(), 'name', 'Mobile secrets are complete');
    for (const name of SECRETS) expect(check.run).toContain(name);
    const env = Object.fromEntries(SECRETS.map((name) => [name, 'x']));
    delete env.ASC_KEY_ID;
    const result = bash(check.run, {
      env: { PATH: process.env.PATH, ...env, ASC_KEY_P8: 'do-not-print' },
    });
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain('ASC_KEY_ID');
    expect(result.stdout + result.stderr).not.toContain('do-not-print');
  });

  it('writes the key and plist with a private umask and checks they decode', () => {
    const write = step(
      upload(),
      'name',
      'Write the Firebase plist and the App Store Connect key',
    );
    expect(write.run).toMatch(/^umask 077$/m);
    expect(write.run).toContain('plutil -lint "$PLIST_PATH"');
    expect(write.run).toContain('-----BEGIN PRIVATE KEY-----');
  });

  describe.skipIf(spawnSync('plutil', ['-help']).error)(
    'decoding the secrets',
    () => {
      const PLIST =
        '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict/></plist>';
      const PEM =
        '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n';
      const b64 = (text) => Buffer.from(text).toString('base64');
      const decode = (plist, key) =>
        inTempDir((dir) => {
          const env = {
            PATH: process.env.PATH,
            PLIST_PATH: join(dir, 'GoogleService-Info.plist'),
            ASC_KEY_PATH: join(dir, 'AuthKey.p8'),
            GOOGLE_SERVICE_INFO_PLIST: plist,
            ASC_KEY_P8: key,
          };
          const script = step(
            upload(),
            'name',
            'Write the Firebase plist and the App Store Connect key',
          ).run;
          const result = bash(script, { env });
          return {
            status: result.status,
            output: result.stdout + result.stderr,
            mode:
              result.status === 0
                ? statSync(env.ASC_KEY_PATH).mode & 0o777
                : null,
          };
        });

      it('accepts a base64 plist and key, leaving the key readable by its owner only', () => {
        const result = decode(b64(PLIST), b64(PEM));
        expect(result.status).toBe(0);
        expect(result.mode).toBe(0o600);
      });

      it('rejects a raw PEM pasted in place of its base64, which macOS would decode silently', () => {
        const result = decode(b64(PLIST), PEM);
        expect(result.status).not.toBe(0);
        expect(result.output).not.toContain('abc');
      });

      it('rejects a plist that is not a plist', () => {
        expect(decode(b64('not a plist'), b64(PEM)).status).not.toBe(0);
      });
    },
  );

  it('exports with an upload that cannot rewrite the build number', () => {
    const exportStep = step(upload(), 'name', 'Export and upload');
    expect(exportStep.run).toContain(
      '<key>destination</key><string>upload</string>',
    );
    expect(exportStep.run).toMatch(
      /<key>manageAppVersionAndBuildNumber<\/key><false\/>/,
    );
  });

  describe('the tag and the dispatch ref', () => {
    const sh = (script, env, options = {}) =>
      inTempDir((dir) => {
        const out = join(dir, 'output');
        const summary = join(dir, 'summary');
        writeFileSync(out, '');
        writeFileSync(summary, '');
        const result = bash(script, {
          cwd: dir,
          ...options,
          env: {
            ...process.env,
            GITHUB_OUTPUT: out,
            GITHUB_STEP_SUMMARY: summary,
            ...env,
          },
        });
        return {
          status: result.status,
          text: result.stdout + result.stderr,
          output: readFileSync(out, 'utf8'),
          summary: readFileSync(summary, 'utf8'),
        };
      });
    const tagStep = () => step(build(), 'id', 'tag').run;
    const run = (tag, runNumber = '42') =>
      sh(tagStep(), { TAG: tag, RUN_NUMBER: runNumber });

    it('runs the ref and tag checks first, before any checkout or build', () => {
      const [first, second, third] = build().steps;
      expect(first.env.REF).toBe('${{ github.ref }}');
      expect(second.id).toBe('tag');
      expect(third.uses).toMatch(/^actions\/checkout@/);
      expect(third.with['fetch-depth']).toBe(0);
    });

    it('accepts only a dispatch from main', () => {
      const script = build().steps[0].run;
      expect(sh(script, { REF: 'refs/heads/main' }).status).toBe(0);
      for (const ref of [
        'refs/heads/release/0.6.x',
        'refs/tags/v0.6.0-next.6',
        'refs/heads/main\nx',
      ]) {
        const result = sh(script, { REF: ref });
        expect(result.status, ref).not.toBe(0);
        expect(result.text, ref).toContain('main');
      }
    });

    it('takes the marketing version from the tag and the build number from the run number', () => {
      const result = run('v0.6.0-next.6');
      expect(result.status).toBe(0);
      expect(result.output).toContain('tag=v0.6.0-next.6\n');
      expect(result.output).toContain('marketing=0.6.0\n');
      expect(result.output).toContain('build=42\n');
      expect(result.summary).toContain('0.6.0');
      expect(result.summary).toContain('42');
    });

    it('refuses everything but a next tag, naming the problem', () => {
      for (const bad of [
        '0.6.0-next.6',
        'v1.2.3',
        'v1.2.3+meta',
        'v1.2.3-rc.1',
        'v1.2.3-next.1;x',
        'v1.2.3-next.1\n',
        'v1.2.3-next.1\nv1.2.3-next.2',
        '',
        'junk',
      ]) {
        const result = run(bad);
        expect(result.status, JSON.stringify(bad)).not.toBe(0);
        expect(result.output, JSON.stringify(bad)).toBe('');
        expect(result.text, JSON.stringify(bad)).toContain('-next.');
      }
    });

    it('fails on a run number that is not an integer', () => {
      expect(run('v0.6.0-next.6', 'abc').status).not.toBe(0);
    });

    it('requires package.json at the tagged commit to equal the tag', () => {
      const script = step(build(), 'name', 'Tag matches package.json').run;
      const at = (version, tag) =>
        inTempDir((dir) => {
          writeFileSync(join(dir, 'package.json'), JSON.stringify({ version }));
          return bash(script, { cwd: dir, env: { ...process.env, TAG: tag } })
            .status;
        });
      expect(at('0.6.0-next.6', 'v0.6.0-next.6')).toBe(0);
      expect(at('0.6.0-next.7', 'v0.6.0-next.6')).not.toBe(0);
    });

    it('refuses a tagged commit without the privacy manifest, which an older tag lacks', () => {
      const script = step(
        build(),
        'name',
        'Tagged commit has the iOS privacy manifest',
      ).run;
      const at = (create) =>
        inTempDir((dir) => {
          if (create) {
            mkdirSync(join(dir, 'ios/App/App'), { recursive: true });
            writeFileSync(join(dir, 'ios/App/App/PrivacyInfo.xcprivacy'), '');
          }
          const result = bash(script, {
            cwd: dir,
            env: { ...process.env, TAG: 'v0.6.0-next.5' },
          });
          return { status: result.status, text: result.stdout + result.stderr };
        });
      expect(at(true).status).toBe(0);
      const missing = at(false);
      expect(missing.status).not.toBe(0);
      expect(missing.text).toContain('v0.6.0-next.5');
      expect(missing.text).toContain('PrivacyInfo.xcprivacy');
    });

    describe('the tagged commit is on main', () => {
      const script = () =>
        step(build(), 'name', 'Tagged commit is on main').run;
      const git = (cwd, ...args) =>
        execFileSync(
          'git',
          ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
          { cwd, encoding: 'utf8' },
        );
      const check = (onMain) =>
        inTempDir((dir) => {
          const origin = join(dir, 'origin');
          const clone = join(dir, 'clone');
          mkdirSync(origin);
          git(origin, 'init', '-q', '-b', 'main');
          git(origin, 'commit', '-q', '--allow-empty', '-m', 'base');
          git(origin, 'checkout', '-q', '-b', 'side');
          git(origin, 'commit', '-q', '--allow-empty', '-m', 'unmerged');
          git(origin, 'tag', 'v0.6.0-next.9');
          if (onMain)
            (git(origin, 'checkout', '-q', 'main', '--'),
              git(origin, 'merge', '-q', 'side'));
          git(dir, 'clone', '-q', origin, clone);
          git(clone, 'checkout', '-q', 'refs/tags/v0.6.0-next.9');
          const result = bash(script(), {
            cwd: clone,
            env: { ...process.env, TAG: 'v0.6.0-next.9' },
          });
          return { status: result.status, text: result.stdout + result.stderr };
        });

      it('passes a tag on main and fails one that is not', () => {
        expect(check(true).status).toBe(0);
        const off = check(false);
        expect(off.status).not.toBe(0);
        expect(off.text).toContain('v0.6.0-next.9');
      });
    });
  });
});

describe('native crypto job', () => {
  const job = workflow.jobs['native-crypto'];

  it('runs the crate checks, the interop test and the SDK test bed only when the classifier asks', () => {
    expect(workflow.jobs.classify.outputs['native-crypto']).toBe(
      '${{ steps.native-crypto.outputs.run }}',
    );
    expect(job.if).toContain("needs.classify.outputs.native-crypto == 'true'");
    expect(
      job.steps.filter((step) => step.run).map((step) => step.run),
    ).toEqual([
      expect.stringMatching(/^rustup toolchain install /),
      'node scripts/native-crypto-pin.mjs',
      'node scripts/third-party-licenses.mjs --check',
      'cargo fmt --check',
      'cargo clippy --locked --all-targets --all-features -- -D warnings',
      'cargo test --locked --all-features',
      // The profile the Android libraries ship with, which nothing else runs.
      'cargo test --locked --release --all-features',
      'pnpm nx run scripts:native-crypto-interop',
      'pnpm nx run scripts:native-crypto-sdk',
    ]);
    for (const { uses } of job.steps.filter((step) => step.uses)) {
      expect(uses).toMatch(/^(\.\/|[\w./-]+@[0-9a-f]{40}$)/);
    }
  });

  describe('change detection', () => {
    const script = workflow.jobs.classify.steps.find(
      (step) => step.id === 'native-crypto',
    ).run;
    const env = {
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
    };
    let repo;
    let base;
    const git = (...args) =>
      execFileSync('git', ['-C', repo, ...args], {
        encoding: 'utf8',
        env: {
          ...process.env,
          ...env,
          GIT_AUTHOR_NAME: 'test',
          GIT_AUTHOR_EMAIL: 'test@example.invalid',
          GIT_COMMITTER_NAME: 'test',
          GIT_COMMITTER_EMAIL: 'test@example.invalid',
        },
      });
    const detect = (changes, baseSha = base) => {
      for (const [path, content] of Object.entries(changes)) {
        mkdirSync(dirname(join(repo, path)), { recursive: true });
        writeFileSync(join(repo, path), content);
      }
      git('add', '-A');
      git('commit', '-q', '--allow-empty', '-m', 'change');
      const output = join(repo, '.git', 'output');
      writeFileSync(output, '');
      const result = spawnSync('bash', ['-e', '-c', script], {
        cwd: repo,
        env: { ...process.env, ...env, BASE: baseSha, GITHUB_OUTPUT: output },
        encoding: 'utf8',
      });
      expect(result.status, result.stderr).toBe(0);
      return readFileSync(output, 'utf8').trim();
    };
    const wasm = (version) =>
      `{\n  "dependencies": {\n    "@matrix-org/matrix-sdk-crypto-wasm": "${version}"\n  }\n}\n`;

    beforeAll(() => {
      repo = mkdtempSync(join(tmpdir(), 'trinity-native-crypto-detect-'));
      git('init', '-q', '-b', 'main');
      writeFileSync(join(repo, 'package.json'), wasm('18.9.0'));
      git('add', '-A');
      git('commit', '-q', '-m', 'base');
      base = git('rev-parse', 'HEAD').trim();
    });
    afterEach(() => git('reset', '-q', '--hard', base));
    afterAll(() => rmSync(repo, { recursive: true, force: true }));

    it.each([
      'native/crypto/src/lib.rs',
      'libs/native/crypto-backend/package.json',
      'scripts/native-crypto-pin.mjs',
      'scripts/native-crypto-sdk.e2e.mjs',
      'patches/matrix-js-sdk@45.0.0.patch',
      'e2e/support/homeserver/lease.mts',
      'e2e/mobile/support/matrix.mts',
      'libs/data-access/matrix-client/src/lib/stale-membership-repair.ts',
      'scripts/project.json',
      '.github/actions/setup/action.yml',
      '.github/workflows/ci.yml',
      'native/third-party/manual.json',
      'scripts/third-party-licenses.mjs',
      'apps/trinity/src/assets/licences/native.json',
      'android/app/build.gradle',
      'android/capacitor.settings.gradle',
      'ios/App/CapApp-SPM/Package.swift',
      'ios/App/App.xcodeproj/project.pbxproj',
      'libs/native/capacitor-push/android/build.gradle',
      'libs/native/capacitor-push/Package.swift',
      'patches/@capacitor__privacy-screen@2.0.1.patch',
    ])('runs when %s changes', (path) => {
      expect(detect({ [path]: 'changed\n' })).toBe('run=true');
    });

    it('runs when the WASM version changes', () => {
      expect(detect({ 'package.json': wasm('18.10.0') })).toBe('run=true');
    });

    it.each([
      '@capacitor/app',
      '@capgo/capacitor-native-biometric',
      '@capawesome/capacitor-badge',
    ])('runs when the %s version changes', (name) => {
      const manifest = `{\n  "dependencies": {\n    "${name}": "8.0.1",\n    "@matrix-org/matrix-sdk-crypto-wasm": "18.9.0"\n  }\n}\n`;
      expect(detect({ 'package.json': manifest })).toBe('run=true');
    });

    it('skips other changes', () => {
      expect(detect({ 'libs/a.ts': 'changed\n' })).toBe('run=false');
    });

    it('runs when the base is missing or unknown', () => {
      expect(detect({ 'libs/a.ts': 'changed\n' }, '')).toBe('run=true');
      expect(detect({}, '0'.repeat(40))).toBe('run=true');
    });
  });
});

describe('Native crypto on Android', () => {
  const PREBUILT = '${{ github.workspace }}/dist/native-crypto-android';
  const ARTIFACT =
    'native-crypto-android-${{ github.run_id }}-${{ github.run_attempt }}';
  const libraries = workflow.jobs['native-crypto-android'];
  const release = workflow.jobs['android-release'];

  it('cross-builds the libraries once per run with a pinned toolchain, behind a source-keyed cache', () => {
    expect(libraries.env).toEqual({
      RUSTUP_TOOLCHAIN: workflow.jobs['native-crypto'].env.RUSTUP_TOOLCHAIN,
      CARGO_NDK_VERSION: '4.1.2',
      ANDROID_NDK_VERSION: '28.2.13676358',
    });
    const cache = libraries.steps.find(({ id }) => id === 'libraries');
    for (const input of [
      'native/crypto/Cargo.lock',
      'native/crypto/src/**',
      'native/crypto/build-android.sh',
      'native/crypto/rust-toolchain.toml',
      'env.RUSTUP_TOOLCHAIN',
      'env.ANDROID_NDK_VERSION',
      'env.CARGO_NDK_VERSION',
    ])
      expect(cache.with.key).toContain(input);
    const runs = libraries.steps.map(({ run }) => run ?? '').join('\n');
    expect(runs).toContain(
      'native/crypto/build-android.sh dist/native-crypto-android',
    );
    // arm64-v8a for phones, x86_64 for emulators: no 32-bit ABI is shipped.
    for (const target of ['aarch64-linux-android', 'x86_64-linux-android'])
      expect(runs).toContain(target);
    for (const target of ['armv7-linux-androideabi', 'i686-linux-android'])
      expect(runs).not.toContain(target);
    expect(runs).toContain(
      'cargo install cargo-ndk --locked --version "$CARGO_NDK_VERSION"',
    );
    const upload = libraries.steps.find(({ uses }) =>
      uses?.startsWith('actions/upload-artifact@'),
    );
    expect(upload.with.name).toBe(ARTIFACT);
    // Read by the jobs that download it: a job run again alone is a later attempt, and would
    // look for a name no job of that attempt uploaded.
    expect(libraries.outputs).toEqual({ artifact: ARTIFACT });
  });

  it('pins the toolchain the crate builds with locally to the one CI uses', () => {
    const toolchain = readFileSync(
      resolve(root, 'native/crypto/rust-toolchain.toml'),
      'utf8',
    );
    expect(toolchain).toContain(
      `channel = "${libraries.env.RUSTUP_TOOLCHAIN}"`,
    );
  });

  it('builds the iOS framework on macOS with the same toolchain, inputs-keyed, and links a caller', () => {
    const framework = workflow.jobs['native-crypto-ios'];
    expect(framework['runs-on']).toBe('xcode-27');
    expect(framework.if).toBe(libraries.if);
    expect(framework.env.RUSTUP_TOOLCHAIN).toBe(libraries.env.RUSTUP_TOOLCHAIN);
    // The cache and the build are the action's, which other workflows run too.
    const action = yaml('.github/actions/native-crypto-ios/action.yml').runs
      .steps;
    expect(framework.steps[1].uses).toBe('./.github/actions/native-crypto-ios');
    const cache = action.find(({ id }) => id === 'framework');
    for (const input of [
      'native/crypto/Cargo.toml',
      'native/crypto/Cargo.lock',
      'native/crypto/src/**',
      'native/crypto/build-ios.sh',
      'steps.key.outputs.xcode',
      'native/crypto/include/**',
      'native/crypto/rust-toolchain.toml',
      'steps.key.outputs.toolchain',
    ])
      expect(cache.with.key).toContain(input);
    const key = action.find(({ id }) => id === 'key').run;
    expect(key).toContain('xcode=$(xcodebuild -version');
    // The job's toolchain, or the pinned file's where a workflow sets none.
    expect(key).toContain(
      'toolchain=${RUSTUP_TOOLCHAIN:-$(sed -n \'s/^channel = "\\(.*\\)"$/\\1/p\' native/crypto/rust-toolchain.toml)}',
    );
    const runs = [...framework.steps, ...action]
      .map(({ run }) => run ?? '')
      .join('\n');
    expect(runs).toContain('native/crypto/build-ios.sh');
    expect(runs).toContain('tee -a "$GITHUB_STEP_SUMMARY"');
    expect(runs).toContain('import TrinityCryptoFFI');
    const script = readFileSync(
      resolve(root, 'native/crypto/build-ios.sh'),
      'utf8',
    );
    const toolchain = readFileSync(
      resolve(root, 'native/crypto/rust-toolchain.toml'),
      'utf8',
    );
    // An iPhone and the arm64 simulator: no Intel simulator slice.
    for (const target of ['aarch64-apple-ios', 'aarch64-apple-ios-sim']) {
      // A boundary after the name: the device target is a prefix of the simulator's.
      expect(runs).toMatch(new RegExp(`--target ${target}(\\s|$)`, 'm'));
      expect(toolchain).toContain(`"${target}"`);
    }
    expect(script).toContain(
      'for target in aarch64-apple-ios aarch64-apple-ios-sim; do',
    );
    for (const text of [runs, script, toolchain])
      expect(text).not.toContain('x86_64-apple-ios');
    const upload = framework.steps.find(({ uses }) =>
      uses?.startsWith('actions/upload-artifact@'),
    );
    expect(upload.with).toMatchObject({
      name: 'native-crypto-ios-${{ github.run_id }}-${{ github.run_attempt }}',
      path: 'native/crypto/dist',
    });
  });

  it('hands the framework to the iOS build, and builds the app without it too', () => {
    const job = workflow.jobs['ios-native-build'];
    expect(job.needs).toContain('native-crypto-ios');
    expect(job.if).toContain("needs.native-crypto-ios.result == 'success'");
    expect(job.strategy.matrix['native-crypto']).toEqual(['on', 'off']);
    expect(job.env.TRINITY_NATIVE_CRYPTO).toBe(
      "${{ matrix.native-crypto == 'on' && '1' || '0' }}",
    );
    const download = job.steps.find(({ uses }) =>
      uses?.startsWith('actions/download-artifact@'),
    );
    // Only the leg that wants the crate: the other must build with no framework on disk.
    expect(download.if).toBe("matrix.native-crypto == 'on'");
    // From the uploading attempt's output: a later attempt that runs this job alone (a
    // re-run of one leg) would otherwise ask for a name the framework job never uploaded.
    expect(workflow.jobs['native-crypto-ios'].outputs.artifact).toBe(
      'native-crypto-ios-${{ github.run_id }}-${{ github.run_attempt }}',
    );
    expect(download.with).toEqual({
      name: '${{ needs.native-crypto-ios.outputs.artifact }}',
      path: 'native/crypto/dist',
    });
    const build = job.steps.findIndex(({ id }) => id === 'ios');
    expect(job.steps.indexOf(download)).toBeLessThan(build);
    const check = job.steps[build + 1];
    expect(check.if).toBeUndefined();
    expect(check.run).toContain('_trinity_crypto_(call_for_machine|free)$');
    expect(check.run).toContain(
      '"$TRINITY_NATIVE_CRYPTO" = 1 ] && [ "$crate" -lt 2 ]',
    );
    expect(check.run).toContain(
      '"$TRINITY_NATIVE_CRYPTO" = 0 ] && [ "$crate" -ne 0 ]',
    );
    // Where the plugin's package looks for the framework, and what turns it off.
    const manifest = readFileSync(
      resolve(root, 'libs/native/capacitor-crypto/Package.swift'),
      'utf8',
    );
    expect(manifest).toContain('environment["TRINITY_NATIVE_CRYPTO"]');
    expect(manifest).toContain('path: "../../../native/crypto"');
    expect(
      readFileSync(resolve(root, 'native/crypto/Package.swift'), 'utf8'),
    ).toContain('path: "dist/TrinityCryptoFFI.xcframework"');
    const targets = JSON.parse(
      readFileSync(resolve(root, 'ios/project.json'), 'utf8'),
    ).targets;
    expect(targets['build-prebuilt'].dependsOn).toContain('test-crypto');
    // The framework has no Intel simulator slice, so no simulator build may ask for one.
    for (const target of ['verify-native', 'build-prebuilt', 'build-e2e'])
      expect(targets[target].options.command).toContain(
        'EXCLUDED_ARCHS=x86_64',
      );
  });

  it('puts the framework in place for the iOS builds outside ci.yml', () => {
    const USES = './.github/actions/native-crypto-ios';
    const nightly = loadWorkflow('e2e-ios-nightly.yml').jobs.ios.steps;
    expect(nightly.findIndex(({ uses }) => uses === USES)).toBeGreaterThan(-1);
    expect(nightly.findIndex(({ uses }) => uses === USES)).toBeLessThan(
      nightly.findIndex(({ id }) => id === 'mobile'),
    );

    // TestFlight builds it away from the key, without a cache, and hands it over as an artifact.
    const { jobs } = loadWorkflow('testflight.yml');
    const built = jobs['native-crypto'];
    expect(built.environment).toBeUndefined();
    expect(JSON.stringify(built)).not.toContain('secrets.');
    expect(built.steps[0].with.ref).toBe('${{ needs.renderer.outputs.sha }}');
    expect(built.steps[1].run).toBe(
      [
        `RUSTUP_TOOLCHAIN=$(sed -n 's/^channel = "\\(.*\\)"$/\\1/p' native/crypto/rust-toolchain.toml)`,
        'export RUSTUP_TOOLCHAIN',
        'rustup toolchain install "$RUSTUP_TOOLCHAIN" --profile minimal \\',
        '  --target aarch64-apple-ios --target aarch64-apple-ios-sim',
        'native/crypto/build-ios.sh',
        '',
      ].join('\n'),
    );
    expect(JSON.stringify(built)).not.toMatch(
      /actions\/cache|native-crypto-ios/,
    );
    expect(built.steps[2].with).toMatchObject({
      name: 'testflight-native-crypto',
      path: 'native/crypto/dist',
      'if-no-files-found': 'error',
    });
    const signing = jobs.testflight.steps;
    const download = signing.findIndex(
      ({ uses, with: w }) =>
        uses?.startsWith('actions/download-artifact@') &&
        w.name === 'testflight-native-crypto',
    );
    expect(signing[download].with.path).toBe('native/crypto/dist');
    expect(download).toBeLessThan(
      signing.findIndex(({ name }) => name === 'Archive'),
    );
    expect(JSON.stringify(signing)).not.toMatch(/cargo|rustup|build-ios/);
  });

  it('builds the emulator test apps for the emulator ABI and the release for arm64 only', () => {
    for (const id of ['mobile-e2e', 'mobile-mas-e2e'])
      expect(workflow.jobs[id].env.TRINITY_ANDROID_ABIS).toBe(
        workflow.jobs[id].env.TRINITY_EMULATOR_ARCH,
      );
    expect(release.env.TRINITY_ANDROID_ABIS).toBeUndefined();
  });

  it('hands the libraries to every Android build, which then needs no Rust', () => {
    for (const id of ['mobile-e2e', 'mobile-mas-e2e', 'android-release']) {
      const job = workflow.jobs[id];
      expect(job.needs).toContain('native-crypto-android');
      expect(job.if).toContain(
        "needs.native-crypto-android.result == 'success'",
      );
      expect(job.env.TRINITY_NATIVE_CRYPTO_PREBUILT).toBe(PREBUILT);
      const download = job.steps.find(({ uses }) =>
        uses?.startsWith('actions/download-artifact@'),
      );
      expect(download.with).toEqual({
        name: '${{ needs.native-crypto-android.outputs.artifact }}',
        path: 'dist/native-crypto-android',
      });
    }
  });

  it('builds a release with native crypto and without it, each checked for isolation', () => {
    expect(release.strategy.matrix['native-crypto']).toEqual(['on', 'off']);
    expect(release.env.TRINITY_NATIVE_CRYPTO).toBe(
      "${{ matrix.native-crypto == 'on' && '1' || '0' }}",
    );
    const runs = release.steps.map(({ run }) => run ?? '');
    const build = runs.findIndex((run) => run.includes('bundleRelease'));
    const check = runs.findIndex((run) =>
      run.startsWith('node scripts/android-release-isolation.mjs'),
    );
    expect(build).toBeGreaterThanOrEqual(0);
    expect(check).toBeGreaterThan(build);
    expect(runs[check]).toContain('app-release.aab');
    expect(runs[check]).toContain('app-release-unsigned.apk');
  });
});

describe('Landing-page screenshot workflow', () => {
  const shots = () => loadWorkflow('site-shots.yml');
  const capture = () => shots().jobs.capture;
  const upload = () => shots().jobs.upload;
  const named = (job, name) => job.steps.find((s) => s.name === name);
  const checkouts = () =>
    capture().steps.filter((s) => s.uses?.startsWith('actions/checkout@'));
  const bash = (script, options) =>
    spawnSync(
      'bash',
      ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script],
      { encoding: 'utf8', ...options },
    );
  const inTempDir = (action) => {
    const dir = mkdtempSync(join(tmpdir(), 'site-shots-'));
    try {
      return action(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('runs only when dispatched by hand with a tag', () => {
    const { on } = shots();
    expect(Object.keys(on)).toEqual(['workflow_dispatch']);
    expect(on.workflow_dispatch.inputs.tag).toMatchObject({
      required: true,
      type: 'string',
    });
  });

  it('grants contents: write to the upload job only', () => {
    const { jobs, permissions } = shots();
    expect(permissions).toEqual({ contents: 'read' });
    expect(Object.keys(jobs)).toEqual(['capture', 'upload']);
    expect(capture().permissions).toEqual({ contents: 'read' });
    expect(upload().permissions).toEqual({
      contents: 'write',
      actions: 'write',
    });
    expect(upload().needs).toEqual('capture');
    // The job with the write token runs no checked-out code.
    expect(
      upload().steps.filter((s) => s.uses?.startsWith('actions/checkout@')),
    ).toEqual([]);
  });

  it('pins every action to a digest and bounds every job', () => {
    for (const job of Object.values(shots().jobs)) {
      expect(job['timeout-minutes']).toBeGreaterThan(0);
      for (const { uses } of job.steps.filter((s) => s.uses)) {
        expect(uses).toMatch(/^(\.\/|[\w./-]+@[0-9a-f]{40}$)/);
      }
    }
  });

  it('runs main’s harness and checks out the tag’s app source, never another repository', () => {
    const [first] = capture().steps;
    expect(first.env.REF).toBe('${{ github.ref }}');
    const [main, tag] = checkouts();
    expect(main.with).toEqual({ 'persist-credentials': false });
    expect(tag.with).toEqual({
      ref: 'refs/tags/${{ steps.tag.outputs.tag }}',
      path: 'dist/release-source',
      'persist-credentials': false,
    });
    expect(checkouts()).toHaveLength(2);
    const steps = capture().steps;
    expect(steps.findIndex((s) => s.with?.path)).toBeGreaterThan(
      steps.findIndex((s) => s.id === 'tag'),
    );
  });

  it('accepts only a dispatch from main', () => {
    const script = capture().steps[0].run;
    const run = (REF) =>
      bash(script, { env: { PATH: process.env.PATH, REF } }).status;
    expect(run('refs/heads/main')).toBe(0);
    for (const ref of ['refs/heads/release/0.7.x', 'refs/tags/v0.7.0']) {
      expect(run(ref), ref).not.toBe(0);
    }
  });

  describe('the tag', () => {
    // A fake gh answers `release view` with $RELEASE, or fails when it is unset.
    const run = (tag, release) =>
      inTempDir((dir) => {
        const bin = join(dir, 'bin');
        const out = join(dir, 'output');
        const calls = join(dir, 'calls');
        mkdirSync(bin);
        writeFileSync(out, '');
        writeFileSync(calls, '');
        writeFileSync(
          join(bin, 'gh'),
          `#!/bin/bash\necho "$*" >> "${calls}"\n[ -n "$RELEASE" ] || { echo 'release not found' >&2; exit 1; }\necho "$RELEASE"\n`,
          { mode: 0o755 },
        );
        const result = bash(capture().steps.find((s) => s.id === 'tag').run, {
          env: {
            PATH: `${bin}:${process.env.PATH}`,
            GITHUB_OUTPUT: out,
            TAG: tag,
            ...(release ? { RELEASE: JSON.stringify(release) } : {}),
          },
        });
        return {
          status: result.status,
          text: result.stdout + result.stderr,
          output: readFileSync(out, 'utf8'),
          calls: readFileSync(calls, 'utf8'),
        };
      });
    const published = { isDraft: false, isPrerelease: false };

    it('passes a published stable release and outputs its version', () => {
      const result = run('v0.7.0', published);
      expect(result.status).toBe(0);
      expect(result.calls).toBe(
        'release view v0.7.0 --json isDraft,isPrerelease\n',
      );
      expect(result.output).toBe('tag=v0.7.0\nversion=0.7.0\n');
    });

    it('refuses anything but a stable version tag before using it', () => {
      for (const bad of [
        '0.7.0',
        'v0.7.0-next.6',
        'v0.7.0;x',
        'v0.7.0\n',
        '$(id)',
        '',
      ]) {
        const result = run(bad, published);
        expect(result.status, JSON.stringify(bad)).not.toBe(0);
        expect(result.calls, JSON.stringify(bad)).toBe('');
        expect(result.output, JSON.stringify(bad)).toBe('');
      }
    });

    it('refuses a draft, a prerelease and a missing release', () => {
      for (const release of [
        { isDraft: true, isPrerelease: false },
        { isDraft: false, isPrerelease: true },
        undefined,
      ]) {
        const result = run('v0.7.0', release);
        expect(result.status, JSON.stringify(release)).not.toBe(0);
        expect(result.output).toBe('');
        expect(result.text).toContain('v0.7.0');
      }
    });
  });

  it('builds the tag’s app and captures main’s scenes against that build', () => {
    const job = capture();
    const { steps } = job;
    const build = named(job, 'Build the release web app');
    expect(build['working-directory']).toBe('dist/release-source');
    expect(build.run).toContain('pnpm install --frozen-lockfile');
    expect(build.run).toContain(
      'pnpm exec nx run trinity:build:production --skipNxCache',
    );
    const use = named(job, 'Serve the release build');
    expect(use.run).toBe('rm -rf www\nmv dist/release-source/www www\n');
    const run = steps.find((s) => s.id === 'capture');
    expect(run.run).toBe(
      'pnpm exec nx run trinity-site-shots:capture-prebuilt',
    );
    expect(run.env.TRINITY_SITE_SHOTS_VERSION).toBe(
      '${{ steps.tag.outputs.version }}',
    );
    expect(steps.indexOf(build)).toBeLessThan(steps.indexOf(use));
    expect(steps.indexOf(use)).toBeLessThan(steps.indexOf(run));
  });

  it('captures the prebuilt app with the same command as the building target', () => {
    const { targets } = JSON.parse(
      readFileSync(resolve(root, 'e2e/site-shots/project.json'), 'utf8'),
    );
    expect(targets['capture-prebuilt'].options.command).toBe(
      targets.capture.options.command.replace(
        ' --build=trinity:build:production',
        '',
      ),
    );
    expect(targets['capture-prebuilt'].options.command).not.toContain(
      '--build',
    );
    // A previous run's shots must not ship with this run's manifest.
    expect(targets.capture.options.command).toMatch(
      /^node -e "require\('node:fs'\)\.rmSync\('dist\/site-shots', \{ recursive: true, force: true \}\)" && /,
    );
  });

  it('zips the shots and the manifest at the archive root', () => {
    const script = named(capture(), 'Zip the shots').run;
    const entries = inTempDir((dir) => {
      mkdirSync(join(dir, 'dist/site-shots'), { recursive: true });
      for (const file of ['hero-desktop-dark.png', 'manifest.json'])
        writeFileSync(join(dir, 'dist/site-shots', file), 'x');
      expect(
        bash(script, {
          cwd: dir,
          env: { PATH: process.env.PATH, GITHUB_WORKSPACE: dir },
        }).status,
      ).toBe(0);
      return execFileSync('unzip', ['-Z1', join(dir, 'site-screenshots.zip')], {
        encoding: 'utf8',
      });
    });
    expect(entries.split('\n').filter(Boolean).sort()).toEqual([
      'hero-desktop-dark.png',
      'manifest.json',
    ]);
  });

  // A published release is immutable, so the archive cannot be one of its assets.
  it('commits the archive to the site-shots branch as <tag>.zip, then redeploys', () => {
    const last = upload().steps.at(-1);
    expect(last.run).not.toContain('gh release upload');
    expect(last.run).toContain('cp site-screenshots.zip "store/$TAG.zip"');
    expect(last.run).toContain('push origin HEAD:site-shots');
    expect(last.run.trim().split('\n').at(-1).trim()).toBe(
      'gh workflow run docs-pages.yml --ref main',
    );
    expect(last.env.TAG).toBe('${{ needs.capture.outputs.tag }}');
    expect(capture().outputs.tag).toBe('${{ steps.tag.outputs.tag }}');
  });

  it('is dispatched from main for every published stable release', () => {
    const { redeploy } = loadWorkflow('docs-pages.yml').jobs;
    const dispatch = redeploy.steps.at(-1);
    expect(dispatch.run).toContain(
      'gh workflow run site-shots.yml --ref main -f tag="$TAG"',
    );
    expect(dispatch.env.TAG).toBe('${{ github.event.release.tag_name }}');
  });

  it('prepares the site from the release before the Pages build, never in pull requests', () => {
    const { build } = loadWorkflow('docs-pages.yml').jobs;
    const runs = build.steps.map((s) => s.run);
    const prepare = runs.indexOf('pnpm nx run site:prepare');
    expect(prepare).toBeGreaterThan(-1);
    expect(prepare).toBeLessThan(
      runs.indexOf('pnpm nx run docs-site:assemble'),
    );
    expect(build.steps[prepare].env.GH_TOKEN).toBe('${{ github.token }}');
    for (const [file, workflow] of [['ci.yml', loadWorkflow('ci.yml')]])
      expect(JSON.stringify(workflow), file).not.toContain('site:prepare');
  });
});
