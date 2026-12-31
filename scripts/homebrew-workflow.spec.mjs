/** The tap only ever receives a published, signed release, written by the deploy key. */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { read, workflow as loadWorkflow } from './workspace-sources.mjs';

const source = read('.github/workflows/homebrew.yml');
const workflow = loadWorkflow('homebrew.yml');
const job = workflow.jobs.tap;
const stepIndex = (name) => job.steps.findIndex((step) => step.name === name);

describe('Homebrew tap workflow', () => {
  it('runs on publish or a repair dispatch, serialized, read-only on this repo', () => {
    expect(workflow.on.release.types).toEqual(['published']);
    expect(workflow.on.workflow_dispatch.inputs.tag.required).toBe(true);
    expect(workflow.concurrency).toEqual({
      group: 'homebrew',
      'cancel-in-progress': false,
    });
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(job['runs-on']).toBe('macos-latest');
  });

  it('gates on signing before generating or pushing anything', () => {
    const gate = stepIndex('App is signed, notarized and stapled');
    const write = stepIndex('Write, check and push the cask');
    expect(gate).toBeGreaterThan(stepIndex('Download the macOS zip'));
    expect(write).toBeGreaterThan(gate);
    const run = job.steps[gate].run;
    expect(run).toContain('codesign --verify --deep --strict');
    expect(run).toContain('spctl --assess --type execute');
    expect(run).toContain('xcrun stapler validate');
  });

  it('uses the deploy key only to check out the tap', () => {
    expect(source.match(/HOMEBREW_TAP_DEPLOY_KEY/g)).toHaveLength(1);
    const tap = job.steps.find(
      (step) => step.with?.repository === 'quwisky/homebrew-trinity',
    );
    expect(tap.with['ssh-key']).toBe('${{ secrets.HOMEBREW_TAP_DEPLOY_KEY }}');
    expect(tap.with.path).toBe('tap');
  });

  it('finishes without a commit when the cask is unchanged', () => {
    const run = job.steps[stepIndex('Write, check and push the cask')].run;
    expect(run.indexOf('status --porcelain')).toBeLessThan(
      run.indexOf('git -C tap commit'),
    );
    expect(run.indexOf('brew audit')).toBeLessThan(
      run.indexOf('git -C tap push'),
    );
  });

  it('trusts the local tap before brew reads its cask', () => {
    const run = job.steps[stepIndex('Write, check and push the cask')].run;
    expect(run.indexOf('brew tap quwisky/trinity')).toBeLessThan(
      run.indexOf('brew trust quwisky/trinity'),
    );
    expect(run.indexOf('brew trust quwisky/trinity')).toBeLessThan(
      run.indexOf('brew audit --cask'),
    );
  });

  it('holds the deploy key in a protected environment and authenticates brew', () => {
    expect(job.environment).toBe('homebrew');
    expect(job.env.HOMEBREW_GITHUB_API_TOKEN).toBe('${{ github.token }}');
  });

  it('allowlists the prerelease casks for the GitHub prerelease audit only while the tap has them', () => {
    const run = job.steps[stepIndex('Write, check and push the cask')].run;
    expect(run).toContain('audit_exceptions/github_prerelease_allowlist.json');
    // brew audit rejects an allowlist naming a cask the tap does not contain, which broke
    // the first stable release before any prerelease cask existed.
    expect(run).toMatch(
      /if \[ -f tap\/Casks\/trinity-chat@next\.rb \]; then\n\s+echo '\{ "trinity@next": "all", "trinity-chat@next": "all" \}' > tap\/audit_exceptions\/github_prerelease_allowlist\.json\n\s*else\n\s+rm -f tap\/audit_exceptions\/github_prerelease_allowlist\.json\n\s*fi/,
    );
    expect(run.indexOf('github_prerelease_allowlist')).toBeLessThan(
      run.indexOf('brew audit --cask'),
    );
  });

  it('verifies the app its cask installs', () => {
    const step = job.steps[stepIndex('App is signed, notarized and stapled')];
    expect(step.env.APP).toBe('${{ steps.release.outputs.app }}');
    expect(step.run).not.toContain('Trinity Chat.app');
    for (const check of [
      'codesign --verify --deep --strict --verbose=2 "unpacked/$APP"',
      'spctl --assess --type execute --verbose "unpacked/$APP"',
      'xcrun stapler validate "unpacked/$APP"',
      '"unpacked/$APP/Contents/Info.plist"',
    ]) {
      expect(step.run).toContain(check);
    }
  });

  it('requires the app minimum macOS to match the cask before writing', () => {
    const run =
      job.steps[stepIndex('App is signed, notarized and stapled')].run;
    expect(run).toContain('LSMinimumSystemVersion');
    expect(run).toContain('13.0');
  });

  it('pins every action by commit SHA', () => {
    for (const step of job.steps.filter((s) => s.uses)) {
      expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
    }
  });

  it('picks the cask and rejects malformed tags in the resolve step', () => {
    const run = job.steps[stepIndex('Resolve the release')].run;
    const resolveTag = (TAG) => {
      const dir = mkdtempSync(join(tmpdir(), 'homebrew-resolve-'));
      const out = join(dir, 'output');
      const result = spawnSync('bash', ['-e', '-c', run], {
        env: { PATH: process.env.PATH, TAG, GITHUB_OUTPUT: out },
      });
      const text = result.status === 0 ? readFileSync(out, 'utf8') : '';
      rmSync(dir, { recursive: true, force: true });
      return { status: result.status, text };
    };
    expect(resolveTag('v0.2.0').text).toContain('cask=trinity-chat\n');
    expect(resolveTag('v0.2.0-next.1').text).toContain(
      'cask=trinity-chat@next\n',
    );
    expect(resolveTag('v0.2.0').text).toContain('app=Trinity Chat.app\n');
    expect(resolveTag('v0.2.0-next.1').text).toContain(
      'app=Trinity Chat Next.app\n',
    );
    expect(resolveTag('v0.2.0-next.1').text).toContain(
      'asset=Trinity-Chat-0.2.0-next.1-arm64-mac.zip\n',
    );
    expect(resolveTag('v0.2.0').text).toContain(
      'asset=Trinity-Chat-0.2.0-arm64-mac.zip\n',
    );
    expect(resolveTag('v0.2.0-beta.1').status).not.toBe(0);
    expect(resolveTag('0.2.0').status).not.toBe(0);
  });

  it('writes the stable cask only for the latest release, before touching the tap', () => {
    const check = stepIndex('Stable cask follows the latest release');
    expect(check).toBeGreaterThan(stepIndex('Resolve the release'));
    const step = job.steps[check];
    expect(step.run).toContain('[ "$CASK" = trinity-chat ] || exit 0');
    expect(step.run).toContain(
      'latest=$(gh api "repos/$GH_REPO/releases/latest" -q .tag_name)',
    );
    expect(step.run).toContain('if [ "$latest" != "$TAG" ]');
    expect(step.run).toContain('::notice::');
    expect(step.run).toContain('echo "skip=true" >> "$GITHUB_OUTPUT"');
    const tap = job.steps.findIndex(
      (s) => s.with?.repository === 'quwisky/homebrew-trinity',
    );
    for (const later of job.steps.slice(check + 1)) {
      expect(later.if, later.name ?? later.uses).toBe(
        "${{ steps.latest.outputs.skip != 'true' }}",
      );
    }
    expect(check).toBeLessThan(tap);
    expect(step.id).toBe('latest');
  });

  it('never rolls a cask back to an older release', () => {
    const run = job.steps[stepIndex('Write, check and push the cask')].run;
    const guard = run.slice(0, run.indexOf('sha=$('));
    const writes = (current, VERSION, CASK = 'trinity-chat@next') => {
      const dir = mkdtempSync(join(tmpdir(), 'homebrew-rollback-'));
      if (current) {
        mkdirSync(join(dir, 'tap/Casks'), { recursive: true });
        writeFileSync(
          join(dir, `tap/Casks/${CASK}.rb`),
          `cask "${CASK}" do\n  version "${current}"\nend\n`,
        );
      }
      const result = spawnSync(
        'bash',
        ['-e', '-o', 'pipefail', '-c', `${guard}echo WRITE`],
        {
          cwd: dir,
          encoding: 'utf8',
          env: { PATH: process.env.PATH, CASK, VERSION },
        },
      );
      rmSync(dir, { recursive: true, force: true });
      expect(result.status).toBe(0);
      return result.stdout.includes('WRITE');
    };
    expect(writes(undefined, '0.7.0-next.3')).toBe(true);
    expect(writes('0.7.0-next.3', '0.7.0-next.3')).toBe(true);
    expect(writes('0.7.0-next.9', '0.7.0-next.10')).toBe(true);
    expect(writes('0.7.0-next.3', '0.8.0-next.0')).toBe(true);
    expect(writes('0.7.0-next.10', '0.7.0-next.9')).toBe(false);
    expect(writes('0.8.0-next.0', '0.7.0-next.3')).toBe(false);
    expect(writes('0.10.0', '0.9.1', 'trinity-chat')).toBe(false);
  });

  /** The step's script on a throwaway tap that holds both casks under their old names. */
  function openTap() {
    const resolve = job.steps[stepIndex('Resolve the release')].run;
    const write = job.steps[stepIndex('Write, check and push the cask')];
    const dir = mkdtempSync(join(tmpdir(), 'homebrew-tap-'));
    // Nothing inherited: under a git hook, GIT_DIR would point at this repository.
    const env = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null' };
    const git = (...args) =>
      execFileSync(
        'git',
        ['-c', 'user.name=t', '-c', 'user.email=t', ...args],
        { cwd: join(dir, 'tap'), encoding: 'utf8', env },
      ).trim();
    const publish = (tag, brew = 'echo "brew $*"') => {
      const output = join(dir, 'output');
      writeFileSync(output, '');
      execFileSync('bash', ['-e', '-c', resolve], {
        env: { ...env, TAG: tag, GITHUB_OUTPUT: output },
      });
      const outputs = Object.fromEntries(
        readFileSync(output, 'utf8')
          .trim()
          .split('\n')
          .map((line) => line.split('=')),
      );
      const stepEnv = Object.fromEntries(
        Object.entries(write.env).map(([name, value]) => [
          name,
          outputs[/steps\.release\.outputs\.(\w+)/.exec(value)[1]],
        ]),
      );
      mkdirSync(join(dir, 'release'), { recursive: true });
      writeFileSync(join(dir, 'release', outputs.asset), 'zip');
      // Homebrew itself is the only stand-in.
      const log = execFileSync(
        'bash',
        ['-e', '-c', `brew() { ${brew}; }\n${write.run}`],
        {
          cwd: dir,
          encoding: 'utf8',
          env: { ...env, ...stepEnv, RUNNER_TEMP: dir, GITHUB_WORKSPACE: dir },
        },
      );
      return {
        casks: git('ls-tree', '--name-only', 'origin/main', 'Casks/').split(
          '\n',
        ),
        prereleases: JSON.parse(
          git(
            'show',
            'origin/main:audit_exceptions/github_prerelease_allowlist.json',
          ),
        ),
        commits: Number(git('rev-list', '--count', 'origin/main')),
        checks: log.match(/^brew (style|audit) .*$/gm),
      };
    };
    symlinkSync(import.meta.dirname, join(dir, 'scripts'));
    mkdirSync(join(dir, 'tap/Casks'), { recursive: true });
    mkdirSync(join(dir, 'tap/audit_exceptions'));
    writeFileSync(join(dir, 'tap/Casks/trinity.rb'), 'old');
    writeFileSync(join(dir, 'tap/Casks/trinity@next.rb'), 'old');
    writeFileSync(
      join(dir, 'tap/audit_exceptions/github_prerelease_allowlist.json'),
      '{ "trinity@next": "all" }',
    );
    git('init', '-q', '--bare', join(dir, 'origin'));
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-qm', 'old names');
    git('remote', 'add', 'origin', join(dir, 'origin'));
    git('push', '-qu', 'origin', 'main');
    return {
      git,
      publish,
      close: () => rmSync(dir, { recursive: true, force: true }),
    };
  }

  it('writes a release under both names and audits both, then has nothing to push', () => {
    const { git, publish, close } = openTap();
    try {
      const prereleases = { 'trinity@next': 'all', 'trinity-chat@next': 'all' };
      expect(publish('v0.2.0-next.1')).toEqual({
        casks: [
          'Casks/trinity-chat@next.rb',
          'Casks/trinity.rb',
          'Casks/trinity@next.rb',
        ],
        prereleases,
        commits: 2,
        checks: [
          'brew style quwisky/trinity/trinity-chat@next',
          'brew audit --cask --strict --online quwisky/trinity/trinity-chat@next',
          'brew style quwisky/trinity/trinity@next',
          'brew audit --cask --strict --online quwisky/trinity/trinity@next',
        ],
      });
      const stable = {
        casks: [
          'Casks/trinity-chat.rb',
          'Casks/trinity-chat@next.rb',
          'Casks/trinity.rb',
          'Casks/trinity@next.rb',
        ],
        prereleases,
        commits: 3,
      };
      expect(publish('v0.2.0')).toEqual({
        ...stable,
        checks: [
          'brew style quwisky/trinity/trinity-chat',
          'brew audit --cask --strict --online quwisky/trinity/trinity-chat',
          'brew style quwisky/trinity/trinity',
          // The one check left out, for the one name homebrew/core has too.
          'brew audit --cask --strict --online --except=token_conflicts quwisky/trinity/trinity',
        ],
      });
      for (const name of ['trinity', 'trinity-chat', 'trinity@next']) {
        expect(git('show', `origin/main:Casks/${name}.rb`)).toContain(
          `cask "${name}" do`,
        );
      }
      expect(publish('v0.2.0')).toEqual({ ...stable, checks: null });
    } finally {
      close();
    }
  });

  it.each(['trinity-chat', 'trinity'])(
    'fails and leaves the tap as it was when the audit of %s fails',
    (refused) => {
      const { git, publish, close } = openTap();
      try {
        const before = git('ls-remote', 'origin');
        expect(() =>
          publish('v0.2.0', `[[ "$*" != audit*/${refused} ]]`),
        ).toThrow(expect.objectContaining({ status: 1 }));
        expect(git('ls-remote', 'origin')).toBe(before);
      } finally {
        close();
      }
    },
  );

  it('refuses drafts before downloading', () => {
    const check = stepIndex('Release is published');
    expect(check).toBeGreaterThan(stepIndex('Resolve the release'));
    expect(check).toBeLessThan(stepIndex('Download the macOS zip'));
    expect(job.steps[check].run).toContain('--json isDraft');
  });
});
