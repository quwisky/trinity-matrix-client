import { join } from 'node:path';
import { MOBILE_IOS_SUITE } from '../support/host-suites.mts';
import { APP_PACKAGE } from './support/session.mts';
import { mobileWdioConfig, workspaceRoot } from './wdio.base.mts';

const iosCapabilities = {
  platformName: 'iOS',
  'appium:automationName': 'XCUITest',
  'appium:udid': process.env['TRINITY_IOS_UDID'],
  'appium:bundleId': APP_PACKAGE,
  'appium:noReset': true,
  'appium:newCommandTimeout': 240,
  // The first session builds WebDriverAgent here, unless CI has already built it.
  'appium:derivedDataPath': join(workspaceRoot, 'dist/ios-wda/DerivedData'),
  'appium:usePrebuiltWDA': process.env['TRINITY_IOS_PREBUILT_WDA'] === '1',
  'appium:wdaLaunchTimeout': 600_000,
  // The runner boots the Simulator without its window; Appium's first session restarts it
  // with the window shown, which took over the default 120 s on a cold hosted runner.
  'appium:simulatorStartupTimeout': 300_000,
  'appium:wdaConnectionTimeout': 600_000,
  'appium:showXcodeLog': true,
  // Web Inspector lists the Capacitor app by process name (process-App), not bundle id.
  'appium:additionalWebviewBundleIds': ['process-App'],
  'appium:webviewConnectTimeout': 60_000,
  // A command sent into a page whose WebContent process died waits out this limit (120 s by
  // default, two thirds of a test's budget). The slowest live answer seen was 43 s.
  'appium:webviewAtomWaitTimeout': 60_000,
  // The app's JS console errors land in appium.log (uploaded and scrubbed).
  'appium:showSafariConsoleLog': true,
  'appium:includeSafariInWebviews': false,
  // The notification prompt appears at first launch, and simctl privacy cannot grant it.
  'appium:autoAcceptAlerts': true,
  // Typing and keyboardShown() need the on-screen keyboard, not the host's.
  'appium:connectHardwareKeyboard': false,
  'appium:forceSimulatorSoftwareKeyboardPresence': true,
};

export const config = mobileWdioConfig({
  suite: MOBILE_IOS_SUITE,
  capabilities: iosCapabilities as WebdriverIO.Capabilities,
  // Session creation waits for the WebDriverAgent build. Appium drops a connection after
  // ten minutes by default (keepAliveTimeout, in seconds), so it has to wait longer too.
  connectionRetryTimeout: 900_000,
  appiumArgs: { keepAliveTimeout: '960' },
  // One hung request must fail once, not 3 x 15 min.
  connectionRetryCount: 0,
  // A slow hosted macOS night ran tests 2.7x longer than a fast one; 180 s was not
  // enough for push-render-ios and sso there.
  testTimeout: 300_000,
  // XCUITest's default script timeout is 0. execute() with an async function runs as an
  // async script, which needs one. Set per session here.
  async before() {
    await browser.setTimeout({ script: 30_000 });
  },
});
