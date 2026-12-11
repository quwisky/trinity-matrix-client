import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const workspaceRoot = join(import.meta.dirname, '..');
const read = (path) => readFileSync(join(workspaceRoot, path), 'utf8');
const androidMain = 'android/app/src/main';
const javaDir = `${androidMain}/java/dev/trinityproject/trinity`;

/**
 * Structural coverage for the native half of sharing into Trinity. It cannot compile Java on
 * Linux CI; it keeps the plugin registered under the name Angular calls, the share actions
 * declared, and the rule that only another app's content URIs are read. Launch proof stays on
 * the host.
 */
describe('share target bridge', () => {
  it('declares the share actions on the main activity', () => {
    const manifest = read(`${androidMain}/AndroidManifest.xml`);
    const filter = manifest
      .split('<intent-filter>')
      .find((block) => block.includes('android.intent.action.SEND"'));

    expect(filter).toBeDefined();
    expect(filter).toContain('android.intent.action.SEND_MULTIPLE');
    expect(filter).toContain('android.intent.category.DEFAULT');
    expect(filter).toContain('android:mimeType="*/*"');
  });

  it('registers the Android plugin before the bridge starts, under the name Angular calls', () => {
    const plugin = read(`${javaDir}/ShareTargetPlugin.java`);
    const activity = read(`${javaDir}/MainActivity.java`);
    const service = read(
      'libs/platform-native/src/lib/share-target.service.ts',
    );

    expect(plugin).toContain('@CapacitorPlugin(name = "ShareTarget")');
    expect(service).toContain("const PLUGIN_NAME = 'ShareTarget'");
    for (const method of ['pending', 'copy', 'discard']) {
      expect(plugin).toContain(`public void ${method}(PluginCall call)`);
    }
    expect(plugin).toContain('notifyListeners("shareReceived"');
    const register = activity.indexOf(
      'registerPlugin(ShareTargetPlugin.class)',
    );
    const start = activity.indexOf('super.onCreate(savedInstanceState)');
    expect(register).toBeGreaterThan(-1);
    expect(register).toBeLessThan(start);
    // A restored activity must not offer the share it was started with again.
    expect(plugin).toContain('markLaunchIntentHandled()');
  });

  it('keeps every waiting share, handed over one per question', () => {
    const plugin = read(`${javaDir}/ShareTargetPlugin.java`);
    const service = read(
      'libs/platform-native/src/lib/share-target.service.ts',
    );

    // A second share before the first is asked for must not replace it.
    expect(plugin).toContain('Queue<Intent> waiting');
    expect(plugin).toContain('waiting.add(intent)');
    // Capacitor passes the launch intent to load() and then to handleOnNewIntent().
    expect(plugin).toContain('if (waiting.contains(intent)) return false;');
    // So the web side asks again once it is done with the share it was handed.
    expect(service).toMatch(/this\.out = false;\s*this\.next\(\);/);
  });

  it("reads only another app's content URIs", () => {
    const plugin = read(`${javaDir}/ShareTargetPlugin.java`);

    expect(plugin).toContain(
      'ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())',
    );
    // The profile id is parsed as Android parses it, so "00@" is not another profile.
    expect(plugin).toContain('Integer.parseInt(authority.substring(0, at))');
    expect(plugin).toContain(
      '!getContext().getPackageName().equals(provider.packageName)',
    );
  });
});
