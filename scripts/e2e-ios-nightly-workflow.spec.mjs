/** The nightly iOS suite runs outside CI, so its workflow has its own contract. */
import { workflow as loadWorkflow } from './workspace-sources.mjs';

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
    expect(ios.jobs.ios['timeout-minutes']).toBe(130);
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

  it('caches the Swift packages and resolves them, bounded, before the suite', () => {
    const cache = steps.find((step) =>
      step.uses?.startsWith('actions/cache/restore@'),
    );
    expect(cache.with.path).toContain('DerivedData/SourcePackages');
    expect(cache.with.path).toContain('swiftpm/Package.resolved');
    expect(cache.with.key).toContain('steps.toolchain.outputs.xcode');
    // Capacitor's plugins pin their packages through the lockfile, Firebase in the project.
    expect(cache.with.key).toContain("hashFiles('pnpm-lock.yaml'");
    expect(cache.with.key).toContain('project.pbxproj');

    const resolve = steps.find(
      (step) => step.name === 'Resolve Swift packages',
    );
    expect(resolve.run).toContain('--timeout-ms 600000 --');
    // Resolution fails on a duplicate Capacitor until `cap sync` has run, which needs www.
    expect(resolve.run.indexOf('trinity-ios:sync-prebuilt')).toBeLessThan(
      resolve.run.indexOf('xcodebuild'),
    );
    expect(resolve.run).toContain('trinity-ios:sync-prebuilt');
    expect(steps.indexOf(resolve)).toBeGreaterThan(
      steps.findIndex((step) =>
        step.run?.includes('web-bundle-manifest.mjs write'),
      ),
    );
    expect(resolve.run).toContain('xcodebuild -resolvePackageDependencies');
    // The same DerivedData as trinity-ios:build-e2e, or the suite's build resolves again.
    expect(resolve.run).toContain(
      '-derivedDataPath dist/ios-native/DerivedData',
    );
    const index = (predicate) => steps.findIndex(predicate);
    expect(steps.indexOf(resolve)).toBeGreaterThan(steps.indexOf(cache));
    expect(steps.indexOf(resolve)).toBeGreaterThan(
      index((step) => step.uses === './.github/actions/native-crypto-ios'),
    );
    // Saved before the suite, so a red suite still leaves the next night a cache.
    const save = steps.find((step) =>
      step.uses?.startsWith('actions/cache/save@'),
    );
    expect(save.with.path).toBe(cache.with.path);
    expect(save.with.key).toBe(
      '${{ steps.swiftpm.outputs.cache-primary-key }}',
    );
    expect(steps.indexOf(save)).toBe(steps.indexOf(resolve) + 1);
    expect(steps.indexOf(save)).toBeLessThan(
      index((step) => step.id === 'mobile'),
    );
  });
});
