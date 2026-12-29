/** The nightly iOS suite runs outside CI, so its workflow has its own contract. */
import {
  DEFAULT_IOS_DEVICE,
  DEFAULT_IOS_RUNTIME,
} from '../e2e/mobile/simulator.mts';
import { read, workflow as loadWorkflow } from './workspace-sources.mjs';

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
    expect(ios.jobs.ios['timeout-minutes']).toBe(160);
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

  it('builds WebDriverAgent before the suite and caches it per Xcode and driver pin', () => {
    const cache = steps.find((step) => step.id === 'wda');
    expect(cache.uses).toMatch(/^actions\/cache\/restore@/);
    expect(cache.with.key).toContain('steps.toolchain.outputs.xcode');
    // Not a hash of setup-appium.mjs: that also holds the Android driver, which changes often.
    expect(cache.with.key).toContain('steps.toolchain.outputs.xcuitest');
    // The shape the toolchain step's sed reads the version from.
    expect(read('scripts/setup-appium.mjs')).toMatch(
      /xcuitest: { version: '[^']+'/,
    );
    expect(cache.with).not.toHaveProperty('restore-keys');

    const build = steps.find((step) => step.name === 'Build WebDriverAgent');
    const missed = "${{ steps.wda.outputs.cache-hit != 'true' }}";
    expect(build.if).toBe(missed);
    expect(build.run).toContain('build-for-testing');
    // The path and device the sessions use, or they find nothing prebuilt.
    expect(build.run).toContain('-derivedDataPath dist/ios-wda/DerivedData');
    expect(build.run).toContain(
      `name=${DEFAULT_IOS_DEVICE},OS=${DEFAULT_IOS_RUNTIME.replace('iOS ', '')}'`,
    );
    const mobile = steps.find((step) => step.id === 'mobile');
    expect(mobile.env.TRINITY_IOS_PREBUILT_WDA).toBe('1');

    // Saved before the suite, so a red suite still leaves the next night a cache.
    const save = steps[steps.indexOf(build) + 1];
    expect(save.uses).toMatch(/^actions\/cache\/save@/);
    expect(save.if).toBe(missed);
    expect(save.with.path).toBe(cache.with.path);
    expect(save.with.key).toBe('${{ steps.wda.outputs.cache-primary-key }}');
    expect(steps.indexOf(save)).toBeLessThan(steps.indexOf(mobile));
  });

  it('builds the app before the suite starts its homeserver', () => {
    const build = steps.find((step) => step.name === 'Build the app');
    expect(build.run).toContain('--timeout-ms 900000 --');
    expect(build.run).toContain('nx run trinity-ios:build-e2e');
    const mobile = steps.find((step) => step.id === 'mobile');
    expect(steps.indexOf(build)).toBeLessThan(steps.indexOf(mobile));
    // After the bounded resolve, or a hang there uses up this step's limit.
    expect(steps.indexOf(build)).toBeGreaterThan(
      steps.findIndex((step) => step.name === 'Resolve Swift packages'),
    );
    expect(mobile.env.TRINITY_IOS_PREBUILT_APP).toBe('1');
    expect(read('e2e/mobile/run-ios.mts')).toContain(
      "process.env['TRINITY_IOS_PREBUILT_APP'] !== '1'",
    );
  });

  it('caches pip, Appium and Caddy', () => {
    const caches = steps.filter((step) =>
      step.uses?.startsWith('actions/cache@'),
    );
    const byPath = (fragment) =>
      caches.filter((step) => step.with.path.includes(fragment));
    expect(byPath('Library/Caches/pip')[0].with.key).toContain(
      "hashFiles('e2e/support/homeserver/native.mts')",
    );
    expect(byPath('.appium')).toHaveLength(1);
    expect(byPath('trinity-caddy')[0].with.key).toContain('env.CADDY_VERSION');
    expect(caches).toHaveLength(3);
  });

  it('caches the Swift packages and resolves them, bounded, before the suite', () => {
    const cache = steps.find((step) => step.id === 'swiftpm');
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
    // The same DerivedData as trinity-ios:build-e2e, or the app build resolves again.
    expect(resolve.run).toContain(
      '-derivedDataPath dist/ios-native/DerivedData',
    );
    const index = (predicate) => steps.findIndex(predicate);
    expect(steps.indexOf(resolve)).toBeGreaterThan(steps.indexOf(cache));
    expect(steps.indexOf(resolve)).toBeGreaterThan(
      index((step) => step.uses === './.github/actions/native-crypto-ios'),
    );
    // Saved before the suite, so a red suite still leaves the next night a cache.
    const save = steps[steps.indexOf(resolve) + 1];
    expect(save.uses).toMatch(/^actions\/cache\/save@/);
    expect(save.with.path).toBe(cache.with.path);
    expect(save.with.key).toBe(
      '${{ steps.swiftpm.outputs.cache-primary-key }}',
    );
    expect(steps.indexOf(save)).toBeLessThan(
      index((step) => step.id === 'mobile'),
    );
  });
});
