import { join } from 'node:path';
import { MOBILE_ANDROID_SUITE } from '../support/host-suites.mts';
import { mobileWdioConfig, workspaceRoot } from './wdio.base.mts';

export const config = mobileWdioConfig({
  suite: MOBILE_ANDROID_SUITE,
  capabilities: {
    platformName: 'Android',
    'appium:automationName': 'UiAutomator2',
    'appium:udid': process.env['TRINITY_ANDROID_SERIAL'],
    'appium:appPackage': 'dev.trinityproject.trinity',
    'appium:appActivity': '.MainActivity',
    'appium:noReset': true,
    'appium:autoGrantPermissions': true,
    'appium:newCommandTimeout': 240,
    'appium:chromedriverExecutableDir': join(
      workspaceRoot,
      '.appium/chromedriver',
    ),
    // With either of these on, every context lookup or switch runs `dumpsys activity cao`.
    // On Android 16 that dump takes the freezer lock and then the process lock, while an app
    // start takes them in the other order: the system server deadlocks, its watchdog restarts
    // it, and the WebView context never appears. The app's context is picked by package name
    // and chromedriver finds its own version, so neither needs the details.
    'appium:ensureWebviewsHavePages': false,
    'appium:enableWebviewDetailsCollection': false,
    // A chromedriver that fails to attach after an app relaunch ("chrome not reachable" at
    // 60 s) must not stay cached: stop it on leaving the WebView, so connectionRetryCount's
    // retry of the switch starts a fresh one for the running app.
    'appium:recreateChromeDriverSessions': true,
    'appium:nativeWebScreenshot': true,
    acceptInsecureCerts: true,
  },
  appiumArgs: { allowInsecure: '*:chromedriver_autodownload,*:adb_shell' },
  connectionRetryCount: 3,
});
