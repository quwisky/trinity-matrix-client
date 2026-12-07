import { describe, expect, it } from 'vitest';
import {
  BIOMETRIC_PROMPT_COMMAND,
  FINGERPRINT_COUNTS_COMMAND,
  KEYBOARD_SHOWN_COMMAND,
  SECURE_WINDOW_COMMAND,
  SYSTEM_ERROR_DIALOGS_COMMAND,
  WEBVIEW_DEVTOOLS_UNFREEZE_COMMAND,
  nativeCryptoStoresCommand,
  parseBiometricPrompt,
  parseFingerprintCounts,
  parseKeyboardShown,
  parseNativeCryptoStores,
  parseSecureWindow,
  parseSystemErrorDialogs,
  parseWebviewDevtoolsUnfreeze,
} from '../e2e/mobile/support/android-shell.mts';

describe('mobile E2E Android shell probes', () => {
  it('unfreezes every WebView DevTools socket owner sticky, then counts the frozen ones', () => {
    expect(WEBVIEW_DEVTOOLS_UNFREEZE_COMMAND).toContain(
      'grep -o "webview_devtools_remote_[0-9]*" /proc/net/unix',
    );
    expect(WEBVIEW_DEVTOOLS_UNFREEZE_COMMAND).toContain(
      'am unfreeze --sticky "$p"',
    );
    expect(WEBVIEW_DEVTOOLS_UNFREEZE_COMMAND).toContain(
      '/sys/fs/cgroup/apps/uid_*/pid_$p/cgroup.freeze',
    );
    expect(WEBVIEW_DEVTOOLS_UNFREEZE_COMMAND).toMatch(
      /echo "sockets=\$\(echo \$pids \| wc -w\) frozen=\$frozen"$/,
    );
  });

  it('parses the unfreeze summary and rejects anything else', () => {
    expect(parseWebviewDevtoolsUnfreeze('sockets=2 frozen=0\n')).toEqual({
      sockets: 2,
      frozen: 0,
    });
    expect(parseWebviewDevtoolsUnfreeze('sockets=3 frozen=1')).toEqual({
      sockets: 3,
      frozen: 1,
    });
    expect(() => parseWebviewDevtoolsUnfreeze('')).toThrow(/unfreeze summary/);
    expect(() =>
      parseWebviewDevtoolsUnfreeze('/system/bin/sh: am: not found'),
    ).toThrow(/am: not found/);
  });

  it('reads only the mInputShown lines, filtered on the device', () => {
    expect(KEYBOARD_SHOWN_COMMAND).toBe(
      'dumpsys input_method | grep mInputShown; true',
    );
  });

  it('parses mInputShown and rejects output without it', () => {
    expect(parseKeyboardShown('  mInputShown=true mShowRequested=true\n')).toBe(
      true,
    );
    expect(parseKeyboardShown('    mInputShown=false\n')).toBe(false);
    expect(() => parseKeyboardShown('')).toThrow(/mInputShown/);
  });

  it('lists system error dialog windows by title, filtered on the device', () => {
    expect(SYSTEM_ERROR_DIALOGS_COMMAND).toBe(
      'dumpsys window windows | grep -oE "Application (Not Responding|Error): [^ }]+" | sort -u; true',
    );
  });

  it('parses ANR and crash dialog titles and ignores everything else', () => {
    expect(
      parseSystemErrorDialogs(
        'Application Not Responding: com.google.android.apps.nexuslauncher\n' +
          'Application Error: com.android.systemui\r\n',
      ),
    ).toEqual([
      'Application Not Responding: com.google.android.apps.nexuslauncher',
      'Application Error: com.android.systemui',
    ]);
    expect(parseSystemErrorDialogs('')).toEqual([]);
    expect(
      parseSystemErrorDialogs('/system/bin/sh: dumpsys: inaccessible'),
    ).toEqual([]);
  });

  it('counts windows with the SECURE flag, filtered on the device', () => {
    expect(SECURE_WINDOW_COMMAND).toBe(
      'dumpsys window windows | grep -cE "(fl=| )SECURE( |$)"; true',
    );
  });

  it('parses the secure-window count and rejects anything else', () => {
    expect(parseSecureWindow('1\n')).toBe(true);
    expect(parseSecureWindow('2')).toBe(true);
    expect(parseSecureWindow('0\n')).toBe(false);
    expect(() => parseSecureWindow('')).toThrow(/secure-window count/);
    expect(() =>
      parseSecureWindow('/system/bin/sh: dumpsys: inaccessible'),
    ).toThrow(/dumpsys: inaccessible/);
    expect(() => parseSecureWindow('1 window')).toThrow(/secure-window count/);
  });

  it('reads the enrolled and rejected fingerprint counts from the fingerprint service', () => {
    expect(FINGERPRINT_COUNTS_COMMAND).toBe(
      'dumpsys fingerprint | grep -oE "\\"(count|reject)\\":[0-9]+"; true',
    );
    expect(parseFingerprintCounts('"count":1\n"reject":2\n')).toEqual({
      enrolled: 1,
      rejected: 2,
    });
    // A second user's lines follow the first's.
    expect(
      parseFingerprintCounts(
        '"count":0\r\n"reject":0\r\n"count":3\n"reject":4',
      ),
    ).toEqual({ enrolled: 0, rejected: 0 });
    expect(() => parseFingerprintCounts('')).toThrow(/fingerprint counts/);
    expect(() => parseFingerprintCounts('"count":1\n')).toThrow(
      /fingerprint counts/,
    );
    expect(() =>
      parseFingerprintCounts("Can't find service: fingerprint"),
    ).toThrow(/find service: fingerprint/);
  });

  it('reads whether the system biometric prompt is on screen', () => {
    expect(BIOMETRIC_PROMPT_COMMAND).toBe(
      'dumpsys window windows | grep -c "BiometricPrompt"; true',
    );
    expect(parseBiometricPrompt('1\n')).toBe(true);
    expect(parseBiometricPrompt('0\n')).toBe(false);
    expect(() => parseBiometricPrompt('')).toThrow(/biometric-prompt count/);
    expect(() => parseBiometricPrompt('1 window')).toThrow(
      /biometric-prompt count/,
    );
  });

  it('lists the native crypto store files as the app, and nothing without a store', () => {
    expect(nativeCryptoStoresCommand('dev.example.app')).toBe(
      "run-as dev.example.app sh -c 'cd no_backup/crypto 2>/dev/null || exit 0; find . -type f'",
    );
  });

  it('parses native crypto store files and rejects anything else', () => {
    const user = 'a'.repeat(64);
    const device = 'b'.repeat(64);
    expect(
      parseNativeCryptoStores(
        `./${user}/${device}/matrix-sdk-crypto.sqlite3\r\n./${user}/${device}/store-key.wrapped\n`,
      ),
    ).toEqual([
      `${user}/${device}/matrix-sdk-crypto.sqlite3`,
      `${user}/${device}/store-key.wrapped`,
    ]);
    expect(parseNativeCryptoStores('')).toEqual([]);
    expect(() =>
      parseNativeCryptoStores(
        'run-as: package not debuggable: dev.example.app',
      ),
    ).toThrow(/native crypto store listing/);
    expect(() => parseNativeCryptoStores(`./${user}/stray`)).toThrow(
      /native crypto store listing/,
    );
  });
});
