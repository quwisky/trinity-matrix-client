import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const workspaceRoot = join(import.meta.dirname, '..');
const read = (path) => readFileSync(join(workspaceRoot, path), 'utf8');
const androidMain = 'android/app/src/main';
const javaDir = `${androidMain}/java/dev/trinityproject/trinity`;

const iosApp = 'ios/App';

/** The keys of the Swift dictionary literals handed to `call.resolve` and of a share. */
const swiftKeys = (source) =>
  [...source.matchAll(/"(\w+)": /g)].map(([, key]) => key);

/**
 * Structural coverage for the native half of sharing into Trinity. It cannot compile Java or
 * Swift on Linux CI; it keeps the plugins registered under the name Angular calls, with the
 * same methods, event and answer keys, the share actions declared, and the rule that only
 * another app's content URIs are read. Launch proof stays on the host.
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

  it('holds the iOS plugin to the Android contract', () => {
    const host = read(`${iosApp}/App/MainViewController.swift`);
    const plugin = host.slice(host.indexOf('@objc(ShareTargetPlugin)'));
    const java = read(`${javaDir}/ShareTargetPlugin.java`);

    expect(host).toContain(
      'bridge?.registerPluginInstance(ShareTargetPlugin())',
    );
    expect(plugin).toContain('let jsName = "ShareTarget"');
    for (const method of ['pending', 'copy', 'discard']) {
      expect(plugin).toContain(
        `CAPPluginMethod(name: "${method}", returnType: CAPPluginReturnPromise)`,
      );
      expect(plugin).toContain(`@objc func ${method}(_ call: CAPPluginCall)`);
    }
    expect(plugin).toContain('notifyListeners("shareReceived"');
    // Every key either host answers with, so neither can rename one alone.
    const javaKeys = [...java.matchAll(/\.put\("(\w+)"/g)].map(
      ([, key]) => key,
    );
    expect(new Set(swiftKeys(plugin))).toEqual(new Set(javaKeys));
    expect(javaKeys).toEqual(
      expect.arrayContaining(['share', 'id', 'text', 'fileCount', 'files']),
    );
    for (const option of ['id', 'maxBytes']) {
      expect(plugin).toMatch(new RegExp(`call\\.get\\w+\\("${option}"\\)`));
      expect(java).toMatch(new RegExp(`call\\.get\\w+\\("${option}"\\)`));
    }
    // Oldest first, and a share is gone only once the web app discards it.
    expect(plugin).toContain('.sorted()');
    expect(plugin).toContain('taken.remove(id) != nil');
  });

  it('gives the iOS extension and the app one inbox in one App Group', () => {
    const extension = read(
      `${iosApp}/ShareExtension/ShareViewController.swift`,
    );
    const info = read(`${iosApp}/ShareExtension/Info.plist`);
    const host = read(`${iosApp}/App/MainViewController.swift`);
    const group = '<string>group.dev.trinityproject.trinity</string>';

    for (const source of [extension, host]) {
      expect(source).toContain('forInfoDictionaryKey: "TrinityAppGroup"');
      expect(source).toContain('"share-inbox"');
      expect(source).toContain('"manifest.json"');
    }
    for (const path of [
      'App/Info.plist',
      'App/App.entitlements',
      'ShareExtension/Info.plist',
      'ShareExtension/ShareExtension.entitlements',
    ]) {
      expect(read(`${iosApp}/${path}`)).toContain(group);
    }
    // What the extension writes is what the plugin reads.
    for (const key of ['text', 'files', 'unreadable', 'name', 'mimeType']) {
      expect(extension).toContain(`"${key}": `);
      expect(host).toContain(`["${key}"]`);
    }
    expect(info).toContain('com.apple.share-services');
    expect(info).toContain('$(PRODUCT_MODULE_NAME).ShareViewController');
    // A dictionary of what is handled, never a predicate string: App Review rejects
    // TRUEPREDICATE.
    expect(info).toMatch(/<key>NSExtensionActivationRule<\/key>\s*<dict>/);
  });

  it('builds and embeds the iOS extension as it does NotificationService', () => {
    const project = read(`${iosApp}/App.xcodeproj/project.pbxproj`);

    for (const target of ['NotificationService', 'ShareExtension']) {
      expect(project).toContain(
        `/* ${target}.appex in Embed Foundation Extensions */,`,
      );
      expect(project).toContain(`remoteInfo = ${target};`);
      expect(
        project.split(
          `PRODUCT_BUNDLE_IDENTIFIER = dev.trinityproject.trinity.${target};`,
        ),
      ).toHaveLength(3);
      expect(
        project.split(
          `CODE_SIGN_ENTITLEMENTS = ${target}/${target}.entitlements;`,
        ),
      ).toHaveLength(3);
    }
    expect(project).toContain('/* ShareViewController.swift in Sources */,');
    // Every object id is defined once, and every id used is defined.
    const defined = [...project.matchAll(/^\t\t([0-9A-F]{24}) .*?= \{/gm)].map(
      ([, id]) => id,
    );
    expect(new Set(defined).size).toBe(defined.length);
    expect(
      [...new Set(project.match(/\b[0-9A-F]{24}\b/g))].filter(
        (id) => !defined.includes(id),
      ),
    ).toEqual([]);
  });
});
