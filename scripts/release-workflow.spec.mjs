/** Release packaging must not ship a half-signed macOS app. */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import {
  read,
  workflow as loadWorkflow,
  workflows as listWorkflows,
} from './workspace-sources.mjs';

const root = resolve(import.meta.dirname, '..');
const workflow = loadWorkflow('release.yml');
const readJson = (name) =>
  JSON.parse(readFileSync(resolve(root, name), 'utf8'));
const SECRETS = [
  'MAC_CSC_LINK',
  'MAC_CSC_KEY_PASSWORD',
  'APPLE_ID',
  'APPLE_APP_SPECIFIC_PASSWORD',
  'APPLE_TEAM_ID',
];
/** Every signing credential name, including Windows names that are not wired up yet. */
const SIGNING_SECRETS = [...SECRETS, 'WIN_CSC_LINK', 'WIN_CSC_KEY_PASSWORD'];
const signJob = () => workflow.jobs['sign-mac'];
const copyStep = () =>
  signJob().steps.find((step) => step.name === 'Copy the built shell');
const shellJob = () => workflow.jobs['desktop-shell'];

function signingStep() {
  const steps = signJob().steps;
  const index = steps.findIndex(
    (step) => step.name === 'macOS signing secrets are complete',
  );
  return { steps, index, step: steps[index] };
}

function runWith(names) {
  const env = { PATH: process.env.PATH };
  for (const name of names) env[name] = 'set';
  return spawnSync('bash', ['-e', '-c', signingStep().step.run], { env })
    .status;
}

describe('release macOS signing', () => {
  it('checks the secrets in the signing job before electron-builder runs', () => {
    const { steps, index, step } = signingStep();
    expect(index).toBeGreaterThanOrEqual(0);
    const builder = steps.findIndex((s) =>
      s.name?.startsWith('electron-builder'),
    );
    expect(index).toBeLessThan(builder);
    for (const name of SECRETS) {
      expect(step.env[name]).toBe(`\${{ secrets.${name} }}`);
    }
  });

  it('passes with none or all of the secrets and fails with some', () => {
    expect(runWith([])).toBe(0);
    expect(runWith(SECRETS)).toBe(0);
    expect(runWith(['MAC_CSC_LINK'])).not.toBe(0);
    expect(runWith(['APPLE_ID', 'APPLE_TEAM_ID'])).not.toBe(0);
    expect(runWith(SECRETS.slice(0, 4))).not.toBe(0);
  });
});

describe('macOS signing isolation', () => {
  const workflows = listWorkflows();
  const runs = (job) => job.steps.flatMap((step) => step.run ?? []);

  it('reads the signing secrets only in the macOS signing job', () => {
    expect(workflows.length).toBeGreaterThan(0);
    for (const name of workflows) {
      const { jobs } = loadWorkflow(name);
      for (const [id, job] of Object.entries(jobs)) {
        if (name === 'release.yml' && id === 'sign-mac') continue;
        const text = JSON.stringify(job);
        for (const secret of SIGNING_SECRETS) {
          // The TestFlight job has its own APPLE_TEAM_ID in the release-mobile environment.
          if (name === 'testflight.yml' && secret === 'APPLE_TEAM_ID') continue;
          expect(text, `${name} ${id}`).not.toContain(`secrets.${secret}`);
        }
      }
    }
  });

  it('passes the secrets to single steps, never to the whole job', () => {
    const job = signJob();
    expect(JSON.stringify(job.env ?? {})).not.toContain('secrets.');
    const reading = job.steps
      .filter((step) => JSON.stringify(step).includes('secrets.'))
      .map((step) => step.name);
    expect(reading).toEqual([
      'macOS signing secrets are complete',
      'electron-builder --mac',
    ]);
  });

  it('keeps the release environment, and its reviewers, on the signing job alone', () => {
    expect(signJob().environment).toBe('release');
    for (const name of workflows) {
      const { jobs } = loadWorkflow(name);
      for (const [id, job] of Object.entries(jobs)) {
        if (name === 'release.yml' && id === 'sign-mac') continue;
        // An environment is a name or { name, url }.
        const environment = job.environment?.name ?? job.environment;
        expect(environment, `${name} ${id}`).not.toBe('release');
      }
    }
  });

  it('never hands a job every secret at once', () => {
    for (const name of workflows) {
      const text = read(`.github/workflows/${name}`)
        .replace(/\s+/g, ' ')
        .toLowerCase();
      // Expression function names are case-insensitive, so toJson(secrets) counts too.
      for (const pattern of ['tojson(secrets)', 'secrets[', 'secrets: inherit'])
        expect(text, `${name} ${pattern}`).not.toContain(pattern);
    }
  });

  it('installs no dependency scripts and runs no workspace build next to the secrets', () => {
    const job = signJob();
    for (const step of job.steps) {
      expect(step.uses ?? '', step.name).not.toMatch(/^\.\//);
    }
    const commands = runs(job);
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) {
      if (/\bpnpm\b.*\b(?:install|i|add)\b/.test(command)) {
        expect(command).toContain('--ignore-scripts');
        expect(command).toContain('--frozen-lockfile');
      }
      expect(command).not.toMatch(
        /\bnx\b|scripts\/|\bpnpm (?:run|build|test|electron:)|\bnpx\b/,
      );
    }
    expect(commands).toContain(
      'pnpm -C electron install --frozen-lockfile --ignore-scripts',
    );
  });

  it('installs pnpm and Node from the pins the setup action uses', () => {
    const setup = parse(
      readFileSync(resolve(root, '.github/actions/setup/action.yml'), 'utf8'),
    ).runs.steps;
    for (const action of ['pnpm/action-setup@', 'actions/setup-node@']) {
      const pinned = setup.find((s) => s.uses?.startsWith(action)).uses;
      expect(signJob().steps.find((s) => s.uses?.startsWith(action)).uses).toBe(
        pinned,
      );
    }
  });

  it('signs the shell one Linux job built, without waiting for the package matrix', () => {
    const shell = shellJob();
    expect(shell['runs-on']).toBe('ubuntu-latest');
    expect(shell.needs).toEqual(['verify', 'release-notes']);
    expect(shell.steps.flatMap((s) => s.run ?? [])).toContain(
      'pnpm electron:build:release',
    );
    expect(JSON.stringify(shell)).not.toContain('secrets.');
    const upload = shell.steps.find((s) =>
      s.uses?.startsWith('actions/upload-artifact@'),
    );
    // Outside draft-release's trinity-* pattern: this is build input, not a release asset.
    expect(upload.with.name).not.toMatch(/^trinity-/);
    expect(upload.with.path.trim().split('\n')).toEqual([
      'electron/dist',
      'electron/www',
    ]);
    const platforms = workflow.jobs.package.strategy.matrix.include.map(
      (leg) => leg.platform,
    );
    expect(platforms).not.toContain('mac');

    const job = signJob();
    expect(job.needs).toEqual(['verify', 'desktop-shell']);
    expect(job.if).toBe(
      "${{ !cancelled() && needs.desktop-shell.result == 'success' }}",
    );
    const download = job.steps.find((s) =>
      s.uses?.startsWith('actions/download-artifact@'),
    );
    // Outside the checkout, so the artifact cannot land on electron-builder's config,
    // its afterPack hook or node_modules.
    expect(download.with).toEqual({
      name: upload.with.name,
      path: '${{ runner.temp }}/desktop-shell',
    });
    const steps = job.steps;
    const copy = steps.indexOf(copyStep());
    expect(copy).toBeGreaterThan(steps.indexOf(download));
    expect(copy).toBeLessThan(
      steps.findIndex((s) => s.name === 'electron-builder --mac'),
    );
    expect(copyStep().env.SHELL_DIR).toBe(download.with.path);
  });

  describe('copying the built shell into the checkout', () => {
    let work;
    beforeEach(() => {
      work = mkdtempSync(join(tmpdir(), 'desktop-shell-'));
      mkdirSync(join(work, 'artifact'));
      mkdirSync(join(work, 'checkout', 'electron'), { recursive: true });
    });
    afterEach(() => rmSync(work, { recursive: true, force: true }));

    const artifact = (path, text = 'x') => {
      mkdirSync(dirname(join(work, 'artifact', path)), { recursive: true });
      writeFileSync(join(work, 'artifact', path), text);
    };
    const copyShell = () =>
      spawnSync('bash', ['-e', '-c', copyStep().run], {
        cwd: join(work, 'checkout'),
        env: { PATH: process.env.PATH, SHELL_DIR: join(work, 'artifact') },
      }).status;
    const copied = (path) => existsSync(join(work, 'checkout/electron', path));

    it('copies dist and www', () => {
      artifact('dist/main.js');
      artifact('www/index.html');
      expect(copyShell()).toBe(0);
      expect(copied('dist/main.js')).toBe(true);
      expect(copied('www/index.html')).toBe(true);
    });

    it.each([
      'electron-builder.yml',
      'electron-builder.config.ts',
      'afterPack.cjs',
      'node_modules/x.js',
    ])('refuses an artifact that also carries %s', (extra) => {
      artifact('dist/main.js');
      artifact('www/index.html');
      artifact(extra);
      expect(copyShell()).not.toBe(0);
      expect(copied('dist')).toBe(false);
      expect(copied(extra)).toBe(false);
    });

    it('refuses an artifact without both directories', () => {
      artifact('dist/main.js');
      expect(copyShell()).not.toBe(0);
      expect(copied('dist')).toBe(false);
    });

    it('refuses an artifact holding a symbolic link', () => {
      artifact('dist/main.js');
      artifact('www/index.html');
      symlinkSync('../../afterPack.cjs', join(work, 'artifact/www/hook.cjs'));
      expect(copyShell()).not.toBe(0);
      expect(copied('www')).toBe(false);
    });
  });

  it('packages and uploads the macOS installers under the name the draft collects', () => {
    const job = signJob();
    const builder = job.steps.find((s) => s.name === 'electron-builder --mac');
    expect(builder['working-directory']).toBe('electron');
    expect(builder.run).toBe(
      'pnpm exec electron-builder --config electron-builder.config.ts --mac --publish never',
    );
    expect(builder.env).toEqual({
      CSC_LINK: '${{ secrets.MAC_CSC_LINK }}',
      CSC_KEY_PASSWORD: '${{ secrets.MAC_CSC_KEY_PASSWORD }}',
      CSC_IDENTITY_AUTO_DISCOVERY: "${{ secrets.MAC_CSC_LINK != '' }}",
      APPLE_ID: '${{ secrets.APPLE_ID }}',
      APPLE_APP_SPECIFIC_PASSWORD: '${{ secrets.APPLE_APP_SPECIFIC_PASSWORD }}',
      APPLE_TEAM_ID: '${{ secrets.APPLE_TEAM_ID }}',
    });
    const upload = job.steps.find((s) =>
      s.uses?.startsWith('actions/upload-artifact@'),
    );
    expect(upload.with.name).toBe('trinity-mac');
    expect(upload.with.path.trim().split('\n')).toEqual([
      'electron/release/*.dmg',
      'electron/release/*.zip',
    ]);
    expect(workflow.jobs['draft-release'].needs).toContain('sign-mac');
  });

  it('packages Linux and Windows through the release-channel config', () => {
    const step = workflow.jobs.package.steps.find(
      (s) => s.name === 'electron-builder ${{ matrix.flag }}',
    );
    expect(step['working-directory']).toBe('electron');
    expect(step.run).toBe(
      'pnpm exec electron-builder --config electron-builder.config.ts ${{ matrix.flag }} --publish never',
    );
  });
});

describe('release branches', () => {
  const ref = "startsWith(github.ref_name, 'release/')";
  const releasePlease = () =>
    workflow.jobs['release-please'].steps.find((s) => s.id === 'release');

  it('runs on main and release/** pushes', () => {
    expect(workflow.on.push.branches).toEqual(['main', 'release/**']);
  });

  it('picks the release-please config and manifest by branch', () => {
    const { with: w } = releasePlease();
    expect(w['config-file']).toBe(
      `\${{ ${ref} && 'release-please-config.json' || 'release-please-config.next.json' }}`,
    );
    expect(w['manifest-file']).toBe(
      `\${{ ${ref} && '.release-please-manifest.json' || '.release-please-manifest.next.json' }}`,
    );
  });

  it('requires the tagged commit on main or a release branch', () => {
    const run = workflow.jobs.verify.steps.find((s) =>
      s.name?.startsWith('Tagged commit'),
    ).run;
    expect(run).toContain('origin/main');
    expect(run).toContain('refs/remotes/origin/release/');
    expect(run).not.toContain('origin/develop');
  });

  it('configures versioning per line', () => {
    expect(readJson('release-please-config.json').versioning).toBe(
      'always-bump-patch',
    );
    expect(readJson('release-please-config.next.json').versioning).toBe(
      'prerelease',
    );
  });

  describe('first stable release on a release branch', () => {
    const steps = () => workflow.jobs['release-please'].steps;
    const step = (id) => steps().find((s) => s.id === id);
    const at = (id) => steps().findIndex((s) => s.id === id);
    const onReleaseBranch = `\${{ ${ref} }}`;

    it('finds the version from the tags, only on release branches', () => {
      const checkout = steps().find((s) =>
        s.uses?.startsWith('actions/checkout@'),
      );
      expect(checkout.if).toBe(onReleaseBranch);
      // Every tag and the whole history: the helper reads the tags reachable from HEAD.
      expect(checkout.with).toMatchObject({
        'fetch-depth': 0,
        'persist-credentials': false,
      });
      const node = steps().find((s) =>
        s.uses?.startsWith('actions/setup-node@'),
      );
      expect(node.if).toBe(onReleaseBranch);
      expect(node.with['node-version-file']).toBe('.nvmrc');
      const version = step('version');
      expect(version.if).toBe(onReleaseBranch);
      expect(version.env.BRANCH).toBe('\${{ github.ref_name }}');
      // A failing helper must fail the job, not fall back to a patch release PR.
      expect(version.run.split('\n')).toEqual([
        'version=$(node scripts/release-version.mjs "$BRANCH")',
        'echo "version=$version" | tee -a "$GITHUB_OUTPUT"',
        '',
      ]);
      expect(at('version')).toBeLessThan(at('first-release-pr'));
    });

    it('installs the CLI from its own lockfile without install scripts', () => {
      const pnpm = steps().find((s) =>
        s.uses?.startsWith('pnpm/action-setup@'),
      );
      expect(pnpm.if).toBe(onReleaseBranch);
      const install = step('release-please-cli');
      expect(install.if).toBe("\${{ steps.version.outputs.version != '' }}");
      expect(install.run).toBe(
        'pnpm -C tools/release-please install --frozen-lockfile --ignore-scripts',
      );
      expect(at('release-please-cli')).toBeLessThan(at('first-release-pr'));
      const manifest = readJson('tools/release-please/package.json');
      expect(manifest.devDependencies['release-please']).toMatch(
        /^\d+\.\d+\.\d+$/,
      );
      expect(
        readFileSync(
          resolve(root, 'tools/release-please/pnpm-lock.yaml'),
          'utf8',
        ),
      ).toContain(
        `release-please@${manifest.devDependencies['release-please']}`,
      );
    });

    it('runs no unlocked package in any workflow', () => {
      const dir = resolve(root, '.github/workflows');
      for (const name of listWorkflows()) {
        expect(readFileSync(resolve(dir, name), 'utf8'), name).not.toMatch(
          /\bnpx\b|\bpnpm dlx\b/,
        );
      }
    });

    it('opens the release PR with the pinned CLI and --release-as when there is a version', () => {
      const cli = step('first-release-pr');
      expect(cli.if).toBe("\${{ steps.version.outputs.version != '' }}");
      expect(cli.env).toEqual({
        TOKEN: '\${{ steps.app-token.outputs.token }}',
        VERSION: '\${{ steps.version.outputs.version }}',
      });
      expect(
        cli.run
          .trim()
          .split(/\s+/)
          .filter((w) => w !== '\\'),
      ).toEqual([
        'pnpm',
        '-C',
        'tools/release-please',
        'exec',
        'release-please',
        'release-pr',
        '--token',
        '"$TOKEN"',
        '--repo-url',
        '"$GITHUB_REPOSITORY"',
        '--target-branch',
        '"$GITHUB_REF_NAME"',
        '--config-file',
        'release-please-config.json',
        '--manifest-file',
        '.release-please-manifest.json',
        '--release-as',
        '"$VERSION"',
      ]);
      expect(at('first-release-pr')).toBeLessThan(at('release'));
    });

    it('lets the action only tag and release when the CLI ran', () => {
      const action = releasePlease();
      expect(action.if).toBeUndefined();
      expect(action.with['skip-github-pull-request']).toBe(
        "\${{ steps.version.outputs.version != '' }}",
      );
      expect(workflow.jobs['release-please'].outputs).toEqual({
        created: '\${{ steps.release.outputs.release_created }}',
        tag: '\${{ steps.release.outputs.tag_name }}',
      });
    });
  });

  describe('back-merge job', () => {
    const job = () => workflow.jobs['back-merge'];

    it('runs only after a release-please release on a release branch', () => {
      expect(job().needs).toContain('release-please');
      expect(job().needs).not.toContain('verify');
      expect(job().needs).not.toContain('package');
      expect(job().if).toBe(
        `\${{ needs.release-please.outputs.created == 'true' && ${ref} }}`,
      );
    });

    it('runs in the release-app environment that holds the release App key', () => {
      expect(job().environment).toBe('release-app');
    });

    it('mints the pinned App token and runs the script with it', () => {
      const mint = job().steps.find((s) => s.id === 'app-token');
      expect(mint.with).toEqual({
        'client-id': '\${{ vars.RELEASE_APP_CLIENT_ID }}',
        'private-key': '\${{ secrets.RELEASE_APP_PRIVATE_KEY }}',
        'permission-contents': 'write',
        'permission-pull-requests': 'write',
      });
      expect(mint.uses).toMatch(
        /^actions\/create-github-app-token@[0-9a-f]{40}$/,
      );
      const run = job().steps.find((s) => s.run?.includes('back-merge.mjs'));
      expect(run.run).toContain(
        'node main-tools/scripts/back-merge.mjs --tag "$TAG" --branch "$BRANCH"',
      );
      expect(run.env.GH_TOKEN).toBe('\${{ steps.app-token.outputs.token }}');
    });

    it('never pushes to the release branch: it only opens the back-merge PR', () => {
      const steps = job().steps;
      const runs = steps.map((s) => s.run ?? '').join('\n');
      expect(runs).not.toContain('release-as');
      expect(runs).not.toContain('refs/heads/$BRANCH');
      expect(runs).not.toMatch(/git (push|commit)/);
      const run = steps.find((s) => s.run?.includes('back-merge.mjs'));
      expect(run.run).toContain('trinity-release[bot]');
    });

    it("builds with main's back-merge.mjs, the copy the lander rebuilds with", () => {
      const steps = job().steps;
      const checkouts = steps.filter((s) =>
        s.uses?.startsWith('actions/checkout@'),
      );
      const tools = steps.findIndex((s) => s.with?.path === 'main-tools');
      const release = steps.findIndex((s) => s === checkouts[0]);
      const run = steps.findIndex((s) => s.run?.includes('back-merge.mjs'));
      expect(checkouts).toHaveLength(2);
      expect(checkouts[0].with.ref).toBe('\${{ github.ref_name }}');
      expect(steps[tools].with).toMatchObject({
        ref: 'main',
        path: 'main-tools',
        'sparse-checkout': 'scripts/back-merge.mjs',
        'sparse-checkout-cone-mode': false,
        'persist-credentials': false,
      });
      expect(steps[tools].uses).toBe(checkouts[0].uses);
      expect(release).toBeLessThan(tools);
      expect(tools).toBeLessThan(run);
    });

    it('sets up Node before running the script', () => {
      const steps = job().steps;
      const node = steps.findIndex((s) =>
        s.uses?.startsWith('actions/setup-node@'),
      );
      const run = steps.findIndex((s) => s.run?.includes('back-merge.mjs'));
      expect(node).toBeGreaterThanOrEqual(0);
      expect(node).toBeLessThan(run);
      expect(steps[node].with['node-version-file']).toBe('.nvmrc');
    });
  });

  it('mints the release App token only in the reviewer-free release-app environment', () => {
    // Required reviewers on `release` gate packaging; they must not stall the automation.
    for (const name of [
      'release.yml',
      'release-stable.yml',
      'backport.yml',
      'land-back-merge.yml',
    ]) {
      const { jobs } = loadWorkflow(name);
      const minting = Object.entries(jobs).filter(([, job]) =>
        job.steps?.some((s) =>
          s.uses?.startsWith('actions/create-github-app-token@'),
        ),
      );
      expect(minting.length, name).toBeGreaterThan(0);
      for (const [id, job] of minting) {
        expect(job.environment, `${name} ${id}`).toBe('release-app');
      }
    }
  });

  it('scopes each release App token to the permissions its job writes with', () => {
    // Pushes need contents, pull request edits and comments need pull-requests, and the
    // backport label the cut creates needs issues. Reads of this public repository need none.
    const scopes = {
      'release.yml release-please': ['contents', 'pull-requests'],
      'release.yml back-merge': ['contents', 'pull-requests'],
      'release.yml publish': ['contents'],
      // Reads the draft release body, which only writers can see.
      'release.yml release-notes': ['contents'],
      'release-stable.yml cut': ['contents', 'issues'],
      'backport.yml backport': ['contents', 'pull-requests'],
      'land-back-merge.yml land': ['contents'],
    };
    for (const name of Object.keys(scopes).map((key) => key.split(' ')[0])) {
      const { jobs } = loadWorkflow(name);
      for (const [id, job] of Object.entries(jobs)) {
        const mint = job.steps?.find((s) =>
          s.uses?.startsWith('actions/create-github-app-token@'),
        );
        if (!mint) continue;
        const requested = Object.entries(mint.with)
          .filter(([key]) => key.startsWith('permission-'))
          .map(([key, value]) => `${key.slice('permission-'.length)}:${value}`);
        expect(requested, `${name} ${id}`).toEqual(
          scopes[`${name} ${id}`].map((scope) => `${scope}:write`),
        );
      }
    }
  });

  it('does not use the Renovate App in any release workflow', () => {
    for (const name of ['release.yml', 'release-stable.yml']) {
      expect(
        readFileSync(resolve(root, '.github/workflows', name), 'utf8'),
      ).not.toContain('RENOVATE_APP');
    }
  });
});

describe('release-please token', () => {
  const job = () => workflow.jobs['release-please'];

  it('opens release PRs and creates tags with the release App, not the workflow token', () => {
    const mint = job().steps[0];
    expect(mint.id).toBe('app-token');
    expect(mint.uses).toMatch(
      /^actions\/create-github-app-token@[0-9a-f]{40}$/,
    );
    expect(mint.with['client-id']).toBe('${{ vars.RELEASE_APP_CLIENT_ID }}');
    expect(job().environment).toBe('release-app');
    const action = job().steps.find((s) => s.id === 'release');
    expect(action.with.token).toBe('${{ steps.app-token.outputs.token }}');
    expect(job().steps.find((s) => s.id === 'first-release-pr').env.TOKEN).toBe(
      '${{ steps.app-token.outputs.token }}',
    );
    expect(JSON.stringify(job())).not.toContain('github.token');
  });

  it('gives the workflow token no write access in that job', () => {
    expect(job().permissions).toBeUndefined();
    expect(workflow.permissions).toEqual({ contents: 'read' });
  });

  it('creates and moves no tag from any workflow script', () => {
    // Tags come only from release-please's createRelease, with the release App token.
    for (const name of listWorkflows()) {
      const { jobs } = loadWorkflow(name);
      for (const [id, job] of Object.entries(jobs)) {
        for (const script of (job.steps ?? []).flatMap((s) => s.run ?? [])) {
          // One logical command per line: join backslash continuations.
          const run = script.replace(/\\\n/g, ' ');
          expect(run, `${name} ${id}`).not.toMatch(/\bgit\s+tag\b/);
          expect(run, `${name} ${id}`).not.toMatch(
            /\bgit\s+push\b[^\n]*(?:--tags|--follow-tags|refs\/tags)/,
          );
          // gh release create makes a missing tag unless --verify-tag forbids it.
          for (const create of run.match(/gh release create[^\n]*/g) ?? [])
            expect(create, `${name} ${id}`).toContain('--verify-tag');
        }
      }
    }
  });
});

describe('release run queue', () => {
  it('queues every release run behind the one in flight, in one group with Release stable', () => {
    // Without `queue: max` a group holds one pending run: a push to main would replace a
    // queued stable release or re-package, which then never tags, drafts or back-merges.
    expect(workflow.concurrency).toEqual({
      group: 'release',
      queue: 'max',
      'cancel-in-progress': false,
    });
    expect(loadWorkflow('release-stable.yml').concurrency).toEqual(
      workflow.concurrency,
    );
  });
});

describe('draft release upload', () => {
  const step = workflow.jobs['draft-release'].steps.find(
    (s) => s.name === 'Create or update the draft release',
  );

  /** Runs the step against a `gh` whose `release view` prints `isDraft` or fails. */
  function upload(view) {
    const dir = mkdtempSync(join(tmpdir(), 'draft-release-'));
    try {
      mkdirSync(join(dir, 'artifacts'));
      writeFileSync(join(dir, 'artifacts/Trinity.dmg'), '');
      writeFileSync(
        join(dir, 'gh'),
        `#!/bin/sh\nif [ "$2" = view ]; then ${view}; fi\necho "$@" >> "${join(dir, 'calls')}"\n`,
        { mode: 0o755 },
      );
      const { status } = spawnSync('bash', ['-e', '-c', step.run], {
        cwd: dir,
        env: { PATH: `${dir}:${process.env.PATH}`, TAG: 'v1.2.3' },
      });
      const calls = join(dir, 'calls');
      return {
        status,
        uploaded: existsSync(calls) && readFileSync(calls, 'utf8'),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('uploads to a draft', () => {
    expect(upload('echo true; exit 0')).toEqual({
      status: 0,
      uploaded: 'release upload v1.2.3 artifacts/Trinity.dmg --clobber\n',
    });
  });

  it.each([
    ['a published release', 'echo false; exit 0'],
    ['a release it could not read', 'exit 1'],
    ['an unexpected answer', 'echo; exit 0'],
  ])('fails without uploading to %s', (_, view) => {
    expect(upload(view)).toEqual({ status: 1, uploaded: false });
  });
});

describe('release publishing job', () => {
  const job = workflow.jobs.publish;

  it('waits for the draft and reads the tag from verify', () => {
    expect(job.needs).toEqual(
      expect.arrayContaining(['verify', 'draft-release']),
    );
    expect(job.environment).toBe('release-app');
  });

  it('mints the release App token and runs the script after Node setup', () => {
    const { steps } = job;
    const token = steps.find((s) =>
      s.uses?.startsWith('actions/create-github-app-token@'),
    );
    expect(token.with['client-id']).toBe('\${{ vars.RELEASE_APP_CLIENT_ID }}');
    expect(token.with['private-key']).toBe(
      '\${{ secrets.RELEASE_APP_PRIVATE_KEY }}',
    );
    const node = steps.findIndex((s) =>
      s.uses?.startsWith('actions/setup-node@'),
    );
    const run = steps.findIndex((s) =>
      s.run?.includes('scripts/release-publish.mjs'),
    );
    expect(node).toBeGreaterThanOrEqual(0);
    expect(node).toBeLessThan(run);
    expect(steps[run].env.GH_TOKEN).toBe(
      '\${{ steps.app-token.outputs.token }}',
    );
  });
});

describe('release notes in release builds', () => {
  const notes = workflow.jobs['release-notes'];
  const buildStep = {
    package: (job) =>
      job.steps.find((s) => s.run === 'pnpm electron:build:release'),
    'desktop-shell': (job) =>
      job.steps.find((s) => s.run === 'pnpm electron:build:release'),
    'package-web': (job) =>
      job.steps.find((s) => s.run === 'pnpm nx run trinity:build'),
  };

  it('builds every renderer with its release notes', () => {
    for (const [id, find] of Object.entries(buildStep)) {
      const job = workflow.jobs[id];
      expect(job.needs, id).toContain('release-notes');
      expect(find(job).env, id).toEqual({
        TRINITY_RELEASE_NOTES: 'required',
        TRINITY_CURRENT_RELEASE_NOTES:
          '${{ needs.release-notes.outputs.body }}',
        GITHUB_TOKEN: '${{ github.token }}',
      });
      expect(job.permissions, id).toBeUndefined();
      expect(job.if, id).toBe(
        "${{ !cancelled() && needs.verify.result == 'success' && needs.release-notes.result == 'success' }}",
      );
    }
  });

  it('reads the release body for dispatch re-packages', () => {
    expect(notes.needs).toEqual(['release-please', 'verify']);
    expect(notes.if).toBe(
      "${{ !cancelled() && (github.event_name == 'workflow_dispatch' || needs.release-please.outputs.created == 'true') }}",
    );
    expect(notes.environment).toBe('release-app');
    expect(JSON.stringify(notes)).toContain('${{ needs.verify.outputs.tag }}');
    const read = notes.steps.find((s) => s.run?.includes('gh release view'));
    expect(read.run).toContain('--json body -q .body');
    expect(read.env.GH_TOKEN).toBe('${{ steps.app-token.outputs.token }}');
    expect(notes.outputs.body).toBe('${{ steps.body.outputs.body }}');
  });
});

describe('release Android signing', () => {
  const ANDROID_SECRETS = [
    'ANDROID_KEYSTORE_BASE64',
    'ANDROID_KEYSTORE_PASSWORD',
    'ANDROID_KEY_ALIAS',
    'ANDROID_KEY_PASSWORD',
  ];
  const build = () => workflow.jobs['android-apk'];
  const job = () => workflow.jobs['sign-android'];
  const SECRETS_STEP = 'Sign the release APK';
  const secretsStep = () => job().steps.find((s) => s.name === SECRETS_STEP);
  const uses = (j, prefix) => j.steps.find((s) => s.uses?.startsWith(prefix));
  const ci = loadWorkflow('ci.yml');
  const ciUses = (prefix) =>
    Object.values(ci.jobs)
      .flatMap((j) => j.steps ?? [])
      .find((s) => s.uses?.startsWith(prefix)).uses;

  it('sign-android is the only job that reads ANDROID_* secrets, only in its secrets step', () => {
    for (const name of listWorkflows()) {
      for (const [id, j] of Object.entries(loadWorkflow(name).jobs)) {
        const isSign = name === 'release.yml' && id === 'sign-android';
        const reading = (j.steps ?? [])
          .filter((s) => /secrets\.ANDROID_/.test(JSON.stringify(s)))
          .map((s) => s.name);
        expect(reading, `${name} ${id}`).toEqual(isSign ? [SECRETS_STEP] : []);
        if (isSign) {
          const reads = j.steps.filter((s) =>
            JSON.stringify(s).includes('secrets.'),
          );
          expect(reads).toEqual([secretsStep()]);
          const { steps, ...rest } = j;
          expect(JSON.stringify(rest)).not.toContain('secrets.');
        }
      }
    }
    expect(secretsStep().env).toEqual({
      ...Object.fromEntries(
        ANDROID_SECRETS.map((name) => [name, `\${{ secrets.${name} }}`]),
      ),
      SIGNED_APK: '${{ steps.align.outputs.apk }}',
    });
    const { run } = secretsStep();
    for (const leak of [
      /GITHUB_ENV/,
      /GITHUB_OUTPUT/,
      /set -x/,
      /echo\s+"?\$\{?ANDROID_/,
      /\bprintenv\b/,
      /(^|[;&|]\s*)env\s*($|[;&|])/m,
      // Only the decode and apksigner run next to the secrets.
      /\bnode\b/,
    ])
      expect(run).not.toMatch(leak);
  });

  it('only sign-android uses environment release-android', () => {
    expect(job().environment).toBe('release-android');
    expect(build().environment).toBeUndefined();
    for (const name of listWorkflows()) {
      for (const [id, j] of Object.entries(loadWorkflow(name).jobs)) {
        const environment = j.environment?.name ?? j.environment;
        expect(environment === 'release-android', `${name} ${id}`).toBe(
          name === 'release.yml' && id === 'sign-android',
        );
      }
    }
  });

  it('sign-android fails on a missing secret before building', () => {
    const { run } = secretsStep();
    const check = run.indexOf('exit 1');
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(run.indexOf('base64 -d'));
    expect(run.indexOf('base64 -d')).toBeLessThan(
      run.indexOf('apksigner sign'),
    );
    for (const missing of ANDROID_SECRETS) {
      const env = { PATH: process.env.PATH, RUNNER_TEMP: tmpdir() };
      for (const name of ANDROID_SECRETS)
        if (name !== missing) env[name] = 'fake-secret-value';
      const result = spawnSync('bash', ['-e', '-c', run], {
        env,
        encoding: 'utf8',
      });
      const printed = result.stdout + result.stderr;
      expect(result.status, missing).not.toBe(0);
      expect(printed).toContain(missing);
      expect(printed).not.toContain('fake-secret-value');
    }
  });

  it('sign-android signs with apksigner, reading the passwords from the environment', () => {
    const { run } = secretsStep();
    expect(run).toContain('umask 077');
    expect(run).toContain('base64 -d > "$RUNNER_TEMP/release.jks"');
    expect(run.replace(/\\\n\s*/g, '')).toMatch(
      /apksigner sign --v4-signing-enabled false --ks "\$RUNNER_TEMP\/release\.jks" --ks-key-alias "\$ANDROID_KEY_ALIAS" --ks-pass env:ANDROID_KEYSTORE_PASSWORD --key-pass env:ANDROID_KEY_PASSWORD --out "\$SIGNED_APK" "\$RUNNER_TEMP\/unsigned\.apk"/,
    );
  });

  it('sign-android deletes the keystore in an always() step', () => {
    const steps = job().steps;
    const cleanup = steps.find((s) => s.run?.includes('rm -f'));
    expect(cleanup.if).toBe('${{ always() }}');
    expect(cleanup.run.trim()).toBe('rm -f "$RUNNER_TEMP/release.jks"');
    expect(steps.indexOf(cleanup)).toBe(steps.indexOf(secretsStep()) + 1);
  });

  it('sign-android builds nothing: no pnpm, nx, Gradle, setup action or Java', () => {
    const j = job();
    expect(j.needs).toEqual(['verify', 'android-apk']);
    expect(j.if).toBe(
      "${{ !cancelled() && needs.android-apk.result == 'success' }}",
    );
    expect(j.steps.map((s) => s.uses?.split('@')[0] ?? s.name)).toEqual([
      'actions/checkout',
      'actions/setup-node',
      'actions/download-artifact',
      'Check and align the unsigned APK',
      'Sign the release APK',
      'Delete the keystore',
      'Check the signer',
      'actions/upload-artifact',
    ]);
    for (const step of j.steps) {
      expect(step.uses ?? '', step.name).not.toMatch(
        /^\.\/|^actions\/setup-java@|^pnpm\//,
      );
      expect(step.run ?? '', step.name).not.toMatch(/\bpnpm\b|\bnx\b|gradlew/);
    }
    const checkout = uses(j, 'actions/checkout@');
    expect(checkout.with).toEqual({
      ref: 'refs/tags/${{ needs.verify.outputs.tag }}',
      'persist-credentials': false,
      'sparse-checkout-cone-mode': false,
      'sparse-checkout': [
        '/.nvmrc',
        '/package.json',
        'android/release-signing-cert.sha256',
        'scripts/android-version.mjs',
        'scripts/verify-apk-signer.mjs',
        '',
      ].join('\n'),
    });
    const node = uses(j, 'actions/setup-node@');
    expect(node.uses).toBe(uses(signJob(), 'actions/setup-node@').uses);
    expect(node.with).toEqual({ 'node-version-file': '.nvmrc' });
  });

  it('sign-android reads only code-owned files next to the key', () => {
    const owned = read('.github/CODEOWNERS')
      .split('\n')
      .filter((line) => line.startsWith('/'))
      .map((line) => line.split(/\s+/)[0]);
    const covers = (pattern, path) =>
      pattern.endsWith('/')
        ? path.startsWith(pattern)
        : pattern.endsWith('/*')
          ? path.startsWith(pattern.slice(0, -1)) &&
            !path.slice(pattern.length - 1).includes('/')
          : path === pattern;
    const files = uses(job(), 'actions/checkout@')
      .with['sparse-checkout'].trim()
      .split('\n')
      .map((file) => `/${file.replace(/^\//, '')}`);
    for (const file of files)
      expect(
        owned.some((pattern) => covers(pattern, file)),
        file,
      ).toBe(true);
  });

  it('sign-android checks the downloaded APK and its alignment before signing', () => {
    const steps = job().steps;
    const download = uses(job(), 'actions/download-artifact@');
    expect(download.uses).toBe(
      uses(signJob(), 'actions/download-artifact@').uses,
    );
    expect(download.with).toEqual({
      'artifact-ids': '${{ needs.android-apk.outputs.artifact-id }}',
      path: '${{ runner.temp }}/android-apk-unsigned',
    });
    const prepare = steps.find((s) =>
      s.run?.includes('zipalign" -c -P 16 -v 4'),
    );
    expect(prepare.id).toBe('align');
    expect(prepare.env).toEqual({
      APK_SHA256: '${{ needs.android-apk.outputs.sha256 }}',
    });
    expect(prepare.run).toContain('sha256sum -c');
    expect(prepare.run).toContain('"$RUNNER_TEMP/unsigned.apk"');
    expect(prepare.run).toContain(
      'echo "apk=$RUNNER_TEMP/release-android/Trinity-$version.apk" >> "$GITHUB_OUTPUT"',
    );
    expect(JSON.stringify(prepare)).not.toContain('secrets.');

    // The one-APK check runs first and refuses anything else.
    const temp = mkdtempSync(join(tmpdir(), 'android-apk-'));
    try {
      mkdirSync(join(temp, 'android-apk-unsigned'));
      for (const apk of ['a.apk', 'b.apk'])
        writeFileSync(join(temp, 'android-apk-unsigned', apk), 'x');
      const result = spawnSync('bash', ['-e', '-c', prepare.run], {
        env: { PATH: process.env.PATH, RUNNER_TEMP: temp },
        encoding: 'utf8',
      });
      expect(result.status).not.toBe(0);
      expect(result.stdout).toContain('must hold exactly one APK');
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
    expect(steps.indexOf(download)).toBeLessThan(steps.indexOf(prepare));
    expect(steps.indexOf(prepare)).toBeLessThan(steps.indexOf(secretsStep()));
  });

  it('sign-android uploads trinity-android', () => {
    const steps = job().steps;
    const verify = steps.find((s) => s.name === 'Check the signer');
    expect(verify.run).toBe('node scripts/verify-apk-signer.mjs "$SIGNED_APK"');
    expect(verify.env).toEqual({
      SIGNED_APK: '${{ steps.align.outputs.apk }}',
    });
    const upload = uses(job(), 'actions/upload-artifact@');
    expect(steps.indexOf(verify)).toBeGreaterThan(steps.indexOf(secretsStep()));
    expect(steps.indexOf(verify)).toBeLessThan(steps.indexOf(upload));
    expect(upload.uses).toBe(uses(signJob(), 'actions/upload-artifact@').uses);
    expect(upload.with).toMatchObject({
      name: 'trinity-android',
      path: '${{ steps.align.outputs.apk }}',
      'if-no-files-found': 'error',
    });
    expect(
      readFileSync(
        resolve(root, 'android/release-signing-cert.sha256'),
        'utf8',
      ),
    ).toMatch(/^(UNSET|[0-9A-Fa-f:]{64,95})\n$/);
    expect(workflow.jobs['draft-release'].needs).toContain('sign-android');
  });

  it('sign-android has timeout-minutes and persist-credentials false', () => {
    for (const j of [build(), job()]) {
      expect(j['timeout-minutes']).toBeGreaterThan(0);
      expect(uses(j, 'actions/checkout@').with['persist-credentials']).toBe(
        false,
      );
      expect(uses(j, 'actions/checkout@').uses).toBe(
        ciUses('actions/checkout@'),
      );
      for (const step of j.steps)
        if (step.uses && !step.uses.startsWith('./'))
          expect(step.uses, step.uses).toMatch(/@[0-9a-f]{40}$/);
    }
  });

  it('android-apk builds the unsigned APK with the release notes and hands it over', () => {
    const j = build();
    expect(j.needs).toEqual(['verify', 'release-notes']);
    expect(j.if).toBe(
      "${{ !cancelled() && needs.verify.result == 'success' && needs.release-notes.result == 'success' }}",
    );
    expect(j.permissions).toBeUndefined();
    expect(JSON.stringify(j)).not.toContain('secrets.');
    expect(JSON.stringify(j)).not.toContain('TRINITY_ANDROID_');
    const java = uses(j, 'actions/setup-java@');
    expect(java.uses).toBe(ciUses('actions/setup-java@'));
    expect(java.with).toEqual({
      distribution: 'temurin',
      'java-version': '21',
    });
    const apk = j.steps.find(
      (s) => s.run === 'pnpm nx run trinity-android:build-release-apk',
    );
    expect(apk.env).toEqual({
      TRINITY_RELEASE_NOTES: 'required',
      TRINITY_CURRENT_RELEASE_NOTES: '${{ needs.release-notes.outputs.body }}',
      GITHUB_TOKEN: '${{ github.token }}',
    });
    const upload = uses(j, 'actions/upload-artifact@');
    const hash = j.steps.find((s) => s.id === 'hash');
    expect(hash.run).toContain(
      'sha256sum android/app/build/outputs/apk/release/app-release-unsigned.apk',
    );
    expect(j.steps.indexOf(hash)).toBeLessThan(j.steps.indexOf(upload));
    expect(upload.id).toBe('upload');
    // sign-android downloads exactly this upload and checks exactly this hash.
    expect(j.outputs).toEqual({
      'artifact-id': '${{ steps.upload.outputs.artifact-id }}',
      sha256: '${{ steps.hash.outputs.sha256 }}',
    });
    // Outside draft-release's trinity-* pattern: an unsigned APK is not a release asset.
    expect(upload.with).toMatchObject({
      name: 'android-apk-unsigned',
      path: 'android/app/build/outputs/apk/release/app-release-unsigned.apk',
      'if-no-files-found': 'error',
    });
  });
});
