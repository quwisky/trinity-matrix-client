/** The TestFlight upload signs with release secrets, so its workflow fails closed. */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { workflow as loadWorkflow, workflows } from './workspace-sources.mjs';

const root = resolve(import.meta.dirname, '..');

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
