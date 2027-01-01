import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { workflow as loadWorkflow } from './workspace-sources.mjs';

const workspaceRoot = join(import.meta.dirname, '..');

const json = (relativePath) =>
  JSON.parse(readFileSync(join(workspaceRoot, relativePath), 'utf8'));

describe('documentation site projects', () => {
  it.each([
    ['docs-users', 'apps/docs-users', 'dist/docs/users'],
    ['docs-developers', 'apps/docs-developers', 'dist/docs/developers'],
  ])(
    'registers the %s Starlight application with an independent output',
    (name, root, output) => {
      const project = json(`${root}/project.json`);

      expect(project).toMatchObject({
        name,
        projectType: 'application',
        root,
        sourceRoot: `${root}/src`,
        tags: ['type:tool', 'scope:shared'],
      });
      expect(project.targets).toMatchObject({
        serve: {
          executor: 'nx:run-commands',
          options: { command: 'astro dev', cwd: `{workspaceRoot}/${root}` },
        },
        build: {
          executor: 'nx:run-commands',
          outputs: [`{workspaceRoot}/${output}`],
          options: { command: 'astro build', cwd: `{workspaceRoot}/${root}` },
        },
        check: {
          executor: 'nx:run-commands',
          options: { command: 'astro check', cwd: `{workspaceRoot}/${root}` },
        },
      });
    },
  );

  it('registers shared documentation tooling separately from public content', () => {
    const project = json('tools/docs/project.json');

    expect(project).toMatchObject({
      name: 'docs-site',
      projectType: 'library',
      root: 'tools/docs',
      tags: ['type:tool', 'scope:shared'],
    });
    expect(project.targets.check).toMatchObject({
      executor: 'nx:run-commands',
      dependsOn: [
        {
          projects: ['docs-users', 'docs-developers', 'site'],
          target: 'check',
        },
      ],
    });
    expect(project.targets.assemble).toMatchObject({
      executor: 'nx:run-commands',
      outputs: ['{workspaceRoot}/dist/docs-site'],
      dependsOn: expect.arrayContaining([
        {
          projects: ['docs-users', 'docs-developers', 'site'],
          target: 'build',
        },
      ]),
    });
  });

  // Exact pins keep Astro and Starlight moving together; the docs build proves they fit.
  it.each([
    '@astrojs/check',
    '@astrojs/markdown-remark',
    '@astrojs/starlight',
    'astro',
  ])('pins %s to an exact version', (name) => {
    const manifest = json('package.json');

    expect(manifest.devDependencies[name]).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe('documentation site presentation', () => {
  const userConfig = readFileSync(
    join(workspaceRoot, 'apps/docs-users/astro.config.mjs'),
    'utf8',
  );
  const developerConfig = readFileSync(
    join(workspaceRoot, 'apps/docs-developers/astro.config.mjs'),
    'utf8',
  );

  it('shares presentation without sharing public content', () => {
    for (const config of [userConfig, developerConfig]) {
      expect(config).toContain('@docs/shared-theme/trinity.css');
      expect(config).toContain('@docs/shared-components/ChannelBanner.astro');
      expect(config).toContain('@docs/shared-components/SiteFooter.astro');
      expect(config).toContain('@docs/shared-assets/trinity-mark.svg');
    }

    expect(userConfig).toContain("title: 'Trinity Chat User Guide'");
    expect(userConfig).toContain("base: '/users'");
    expect(userConfig).not.toContain('apps/docs-developers/src/content');

    expect(developerConfig).toContain("title: 'Trinity Chat Developer Guide'");
    expect(developerConfig).toContain("base: '/developers'");
    expect(developerConfig).not.toContain('apps/docs-users/src/content');
  });

  it('builds the landing page at the Pages root', () => {
    const siteConfig = readFileSync(
      join(workspaceRoot, 'apps/site/astro.config.mjs'),
      'utf8',
    );

    expect(siteConfig).toContain("base: '/'");
    expect(
      existsSync(join(workspaceRoot, 'tools/docs/portal/index.html')),
    ).toBe(false);
  });
});

describe('legacy documentation replacement', () => {
  it.each([
    'README.md',
    'AGENTS.md',
    'CONTEXT.md',
    '.agents/README.md',
    '.agents/skill-overrides.md',
    '.claude/CLAUDE.md',
    '.claude/README.md',
    'e2e/README.md',
    'e2e/web/production-renderer/README.md',
    'libs/components/storybook-host/README.md',
  ])('does not route %s through the superseded docs tree', (path) => {
    const source = readFileSync(join(workspaceRoot, path), 'utf8');

    expect(source).not.toMatch(
      /(?:^|[\s(])(?:\.\.\/)*docs\/(?:users|contributing|architecture|platforms|reference|agents|maintaining|adr)(?:\/|\))/m,
    );
  });

  it('keeps internal and instruction roots out of public build inputs', () => {
    for (const projectPath of [
      'apps/docs-users/project.json',
      'apps/docs-developers/project.json',
      'tools/docs/project.json',
    ]) {
      const source = readFileSync(join(workspaceRoot, projectPath), 'utf8');
      expect(source).not.toMatch(/docs-internal|\.agents|\.claude/);
    }
  });
});

describe('GitHub Pages documentation publication', () => {
  const workflowPath = join(workspaceRoot, '.github/workflows/docs-pages.yml');
  const workflow = () => loadWorkflow('docs-pages.yml');

  it('defines a dedicated main, release and manual Pages workflow', () => {
    expect(existsSync(workflowPath)).toBe(true);
    expect(workflow().on).toEqual({
      push: { branches: ['main'] },
      release: { types: ['published'] },
      workflow_dispatch: null,
    });
    expect(workflow().permissions).toEqual({ contents: 'read' });
  });

  it('validates, assembles, and uploads exactly one Pages artifact', () => {
    const build = workflow().jobs.build;
    expect(build.permissions).toEqual({ contents: 'read' });
    expect(
      build.steps.flatMap((step) =>
        step.run && step.id !== 'release' ? [step.run] : [],
      ),
    ).toEqual([
      'pnpm format:check',
      'pnpm nx test scripts',
      'pnpm nx run site:prepare',
      'pnpm nx test docs-site',
      'pnpm nx run docs-site:check',
      'pnpm nx run docs-site:assemble',
      `echo 'started=true' >> "$GITHUB_OUTPUT"\npnpm nx run docs-site:e2e\n`,
    ]);

    // A failed or timed-out docs journey must leave its trace, as CI's docs job does.
    const traces = build.steps.filter((step) =>
      step.uses?.startsWith('actions/upload-artifact@'),
    );
    expect(traces).toHaveLength(1);
    expect(traces[0].if).toContain("steps.docs-e2e.outputs.started == 'true'");
    expect(traces[0].with.path.trim()).toBe('dist/.playwright/docs-site/');
    expect(traces[0].with['include-hidden-files']).toBe(true);

    const configured = build.steps.filter((step) =>
      step.uses?.startsWith('actions/configure-pages@'),
    );
    const uploads = build.steps.filter((step) =>
      step.uses?.startsWith('actions/upload-pages-artifact@'),
    );
    expect(configured).toHaveLength(1);
    expect(uploads).toHaveLength(1);
    expect(uploads[0].with).toEqual({ path: 'dist/docs-site' });
    const remoteActions = build.steps.filter(
      (step) => step.uses && !step.uses.startsWith('./'),
    );
    for (const step of remoteActions) {
      expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
    }
  });

  it('deploys only main through a least-privilege protected job', () => {
    const deploy = workflow().jobs.deploy;
    expect(deploy.needs).toBe('build');
    expect(deploy.if).toContain("github.ref == 'refs/heads/main'");
    expect(deploy.permissions).toEqual({
      pages: 'write',
      'id-token': 'write',
    });
    expect(deploy.environment).toEqual({
      name: 'github-pages',
      url: '${{ steps.deployment.outputs.page_url }}',
    });
    const deployment = deploy.steps.filter((step) =>
      step.uses?.startsWith('actions/deploy-pages@'),
    );
    expect(deployment).toHaveLength(1);
    expect(deployment[0].id).toBe('deployment');
    expect(deployment[0].uses).toMatch(/@[0-9a-f]{40}$/);
  });
});

describe('repository and site addresses', () => {
  it('names the old addresses only where they are kept', () => {
    const found = execFileSync(
      'git',
      [
        'grep',
        '--no-line-number',
        '-oP',
        String.raw`trinity-matrix-client|trinity\.trinityproject\.dev|ghcr\.io/quwisky/trinity-web`,
        '--',
        ':!CHANGELOG.md',
        ':!docs-internal/research',
        ':!scripts/documentation-site.spec.mjs',
      ],
      { cwd: workspaceRoot, encoding: 'utf8' },
    );
    const kept = {};
    for (const line of found.trim().split('\n')) {
      const [file, address] = line.split(/:(.*)/);
      kept[file] = [...new Set([...(kept[file] ?? []), address])];
    }

    const site = ['trinity.trinityproject.dev'];
    const image = ['ghcr.io/quwisky/trinity-web'];
    const repository = ['trinity-matrix-client'];
    expect(kept).toEqual({
      // The old image name still gets every release.
      '.github/workflows/container.yml': image,
      'apps/docs-developers/src/content/docs/platforms/web-and-pwa.md': image,
      'docs-internal/maintenance/ci-and-releases.md': image,
      // CLIENT_URI, which providers have registered, and its copies in tests.
      'libs/data-access/auth/src/lib/oidc-client-registration.ts': site,
      'libs/data-access/auth/src/lib/oidc-client.service.spec.ts': site,
      'e2e/mobile/support/mas.mts': site,
      'e2e/support/homeserver/mas/mas.yaml': site,
      'e2e/support/homeserver/qr-sign-in-capability.spec.mts': site,
      'electron/src/release-channel.spec.ts': site,
      // Release data may still link to the old repository name.
      'electron/src/update-check.ts': repository,
      'electron/src/update-check.spec.ts': repository,
      // The old Pages path prefix, which the built site must not link to.
      'tools/docs/validation/artifact.mjs': repository,
      'tools/docs/validation/artifact.spec.mjs': repository,
      'e2e/docs/documentation.spec.ts': repository,
    });
  });
});
