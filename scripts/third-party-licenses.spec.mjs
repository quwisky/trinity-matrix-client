import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildAsset,
  cargoComponents,
  checkProblems,
  declaredNativeDependencies,
  manualComponents,
  npmComponents,
  shippedPackages,
  spdxIds,
} from './third-party-licenses.mjs';

/** An in-memory file tree: `{ dir: { fileName: text } }`, plus the canonical texts by id. */
function fakeIo(tree, canonical = {}) {
  return {
    list: (dir) => Object.keys(tree[dir] ?? {}),
    read: (dir, name) => tree[dir][name],
    canonical: (id) => canonical[id],
  };
}

const crate = (name, license, extra = {}) => ({
  name,
  version: '1.0.0',
  license,
  source: 'registry+https://github.com/rust-lang/crates.io-index',
  repository: `https://example.org/${name}`,
  manifest_path: `/reg/${name}/Cargo.toml`,
  ...extra,
});

describe('spdxIds', () => {
  it.each([
    ['MIT OR Apache-2.0', ['MIT', 'Apache-2.0']],
    [
      '(MIT OR Apache-2.0) AND Unicode-3.0',
      ['MIT', 'Apache-2.0', 'Unicode-3.0'],
    ],
    ['Apache-2.0 WITH LLVM-exception', ['Apache-2.0']],
    ['MIT/Apache-2.0', ['MIT', 'Apache-2.0']],
  ])('reads %s', (expression, ids) => {
    expect(spdxIds(expression)).toEqual(ids);
  });
});

describe('shippedPackages', () => {
  const pkg = (name, version = '1.0.0') => ({ name, version });

  it('keeps the crates cargo tree lists for any target, by name and version', () => {
    const metadata = {
      packages: [
        pkg('app', '0.0.0'),
        pkg('serde'),
        pkg('syn', '1.0.0'),
        pkg('syn', '2.0.0'),
        pkg('jni'),
        pkg('objc'),
        pkg('cc'),
      ],
    };
    const android = `app v0.0.0 (/repo/native/crypto)
serde v1.0.0
syn v2.0.0 (proc-macro)
jni v1.0.0
serde v1.0.0 (*)
`;
    const ios = 'app v0.0.0 (/repo/native/crypto)\nserde v1.0.0\nobjc v1.0.0\n';

    expect(
      shippedPackages(metadata, [android, ios]).map(
        (it) => `${it.name}@${it.version}`,
      ),
    ).toEqual([
      'app@0.0.0',
      'serde@1.0.0',
      'syn@2.0.0',
      'jni@1.0.0',
      'objc@1.0.0',
    ]);
  });
});

describe('shippedPackages with a crate cargo metadata does not know', () => {
  it('names it instead of leaving its licence out', () => {
    expect(() => shippedPackages({ packages: [] }, ['ghost v1.0.0\n'])).toThrow(
      /ghost@1\.0\.0/,
    );
  });
});

describe('cargoComponents', () => {
  it('gives a crate the text of each licence file in its directory', () => {
    const io = fakeIo({
      '/reg/serde': {
        'LICENSE-MIT': 'mit text',
        'LICENSE-APACHE': 'apache text',
        'README.md': 'x',
      },
    });
    expect(
      cargoComponents({ packages: [crate('serde', 'MIT OR Apache-2.0')] }, io),
    ).toEqual([
      {
        name: 'serde',
        version: '1.0.0',
        license: 'MIT OR Apache-2.0',
        group: 'crypto',
        source: 'https://example.org/serde',
        texts: ['apache text', 'mit text'],
      },
    ]);
  });

  it('reads copyright, notice and unlicense files too, and skips a directory', () => {
    const io = fakeIo({
      '/reg/rand': {
        COPYRIGHT: 'c',
        'LICENSE-MIT': 'm',
        NOTICE: 'n',
        UNLICENSE: 'u',
        LICENSES: undefined,
        'Cargo.toml': 'x',
      },
    });
    const [rand] = cargoComponents({ packages: [crate('rand', 'MIT')] }, io);
    expect(rand.texts).toEqual(['c', 'm', 'n', 'u']);
  });

  it('refuses a crate that needs several licences but ships fewer licence files, and says what to do', () => {
    const io = fakeIo({ '/reg/ring': { LICENSE: 'isc', NOTICE: 'n' } });
    expect(() =>
      cargoComponents({ packages: [crate('ring', 'Apache-2.0 AND ISC')] }, io),
    ).toThrow(/ring.*Apache-2\.0 AND ISC.*combined-licence-crates\.json/s);
  });

  it('does not count a directory as a licence file', () => {
    const io = fakeIo({ '/reg/ring': { LICENSE: 'isc', LICENSES: undefined } });
    expect(() =>
      cargoComponents({ packages: [crate('ring', 'Apache-2.0 AND ISC')] }, io),
    ).toThrow(/ships 1 licence/);
  });

  it('keeps a dollar sign in a hand-kept copyright as it is', () => {
    const io = fakeIo({}, { MIT: 'Copyright (c) <year> <copyright holders>' });
    const [odd] = cargoComponents({ packages: [crate('odd', 'MIT')] }, io, {
      odd: 'Copyright (c) $& Co',
    });
    expect(odd.texts).toEqual(['Copyright (c) $& Co']);
  });

  it('accepts such a crate once it is listed as checked by hand', () => {
    const io = fakeIo({ '/reg/ring': { LICENSE: 'both' } });
    const [ring] = cargoComponents(
      { packages: [crate('ring', 'Apache-2.0 AND ISC')] },
      io,
      {},
      ['ring'],
    );
    expect(ring.texts).toEqual(['both']);
  });

  it('refuses a listed crate that no longer needs it', () => {
    const io = fakeIo({ '/reg/serde': { LICENSE: 'x' } });
    expect(() =>
      cargoComponents({ packages: [crate('serde', 'MIT')] }, io, {}, ['serde']),
    ).toThrow(/combined-licence-crates\.json.*serde/s);
  });

  it('refuses a hand-kept copyright that changes nothing', () => {
    const io = fakeIo(
      { '/reg/serde': { LICENSE: 'x' } },
      { 'Apache-2.0': 'Apache License' },
    );
    const packages = [
      crate('serde', 'MIT'),
      crate('matrix-pickle', 'Apache-2.0', {
        manifest_path: '/reg/none/Cargo.toml',
      }),
    ];
    expect(() =>
      cargoComponents({ packages }, io, {
        serde: 'Copyright (c) x',
        gone: 'y',
        'matrix-pickle': 'z',
      }),
    ).toThrow(/serde, gone, matrix-pickle/);
  });

  it("puts a hand-kept copyright in a crate's own licence file that still has the template line", () => {
    const io = fakeIo({
      '/reg/lazy': {
        LICENSE:
          'MIT License\n\nCopyright (c) [year] [fullname]\n\nPermission…',
      },
    });
    const [lazy] = cargoComponents({ packages: [crate('lazy', 'MIT')] }, io, {
      lazy: 'Copyright (c) 2020 Lazy',
    });
    expect(lazy.texts).toEqual([
      'MIT License\n\nCopyright (c) 2020 Lazy\n\nPermission…',
    ]);
  });

  it("leaves out the workspace's own crate", () => {
    const own = crate('trinity-crypto', 'MIT', { source: null });
    expect(cargoComponents({ packages: [own] }, fakeIo({}))).toEqual([]);
  });

  it('falls back to the canonical text of each id when a crate has no licence file', () => {
    const io = fakeIo(
      { '/reg/ruma': { 'README.md': 'x' } },
      { MIT: 'canonical mit', 'Apache-2.0': 'canonical apache' },
    );
    const [ruma] = cargoComponents(
      { packages: [crate('ruma', 'MIT OR Apache-2.0')] },
      io,
    );
    expect(ruma.texts).toEqual(['canonical mit', 'canonical apache']);
  });

  it("puts a hand-kept copyright in the canonical text's placeholder line", () => {
    const io = fakeIo(
      {},
      {
        MIT: 'MIT License\n\nCopyright (c) <year> <copyright holders>\n\nPermission…',
      },
    );
    const [ruma] = cargoComponents({ packages: [crate('ruma', 'MIT')] }, io, {
      ruma: 'Copyright (c) Ruma contributors',
    });
    expect(ruma.texts).toEqual([
      'MIT License\n\nCopyright (c) Ruma contributors\n\nPermission…',
    ]);
  });

  it('names the crate and the id that has no text at all', () => {
    const io = fakeIo({}, { MIT: 'canonical mit' });
    expect(() =>
      cargoComponents({ packages: [crate('odd', 'MIT OR Zlib')] }, io),
    ).toThrow(/odd.*Zlib/);
  });

  it('refuses a crate that declares no licence', () => {
    expect(() =>
      cargoComponents({ packages: [crate('bare', null)] }, fakeIo({})),
    ).toThrow(/bare/);
  });
});

describe('npmComponents', () => {
  const pkg = (dir, name, repository) => ({
    dir,
    manifest: { name, version: '8.0.0', license: 'MIT', repository },
  });

  it('puts the platform packages in their own group', () => {
    const io = fakeIo({ '/a': { LICENSE: 'a' }, '/i': { LICENSE: 'i' } });
    const groups = npmComponents(
      [pkg('/a', '@capacitor/android'), pkg('/i', '@capacitor/ios')],
      io,
    ).map((component) => [component.name, component.group, component.texts]);
    expect(groups).toEqual([
      ['@capacitor/android', 'android', ['a']],
      ['@capacitor/ios', 'ios', ['i']],
    ]);
  });

  it('lists a plugin once for each native folder it has', () => {
    const io = fakeIo({
      '/p': { LICENSE: 'p', android: '', ios: '' },
      '/q': { LICENSE: 'q', ios: '' },
    });
    const groups = npmComponents(
      [
        pkg('/p', '@capacitor/app'),
        pkg('/q', '@capgo/capacitor-x'),
        pkg('/none', '@capacitor/core'),
      ],
      io,
    ).map((component) => `${component.name}:${component.group}`);
    expect(groups).toEqual([
      '@capacitor/app:android',
      '@capacitor/app:ios',
      '@capgo/capacitor-x:ios',
    ]);
  });

  it('reads the source from the repository, without git+ and .git', () => {
    const io = fakeIo({ '/e': { LICENSE: 'e' }, '/f': { LICENSE: 'f' } });
    const sources = npmComponents(
      [
        pkg('/e', '@capacitor/ios', {
          type: 'git',
          url: 'git+https://github.com/ionic-team/capacitor.git',
        }),
        pkg('/f', '@capacitor/ios', 'https://github.com/electron/electron'),
      ],
      io,
    ).map((component) => component.source);
    expect(sources).toEqual([
      'https://github.com/ionic-team/capacitor',
      'https://github.com/electron/electron',
    ]);
  });

  it('names a package that ships no licence file', () => {
    expect(() =>
      npmComponents([pkg('/e', '@capacitor/ios')], fakeIo({ '/e': {} })),
    ).toThrow(/@capacitor\/ios/);
  });
});

describe('manualComponents', () => {
  it('attaches the canonical text of the entry licence', () => {
    const entry = {
      name: 'androidx.core:core',
      group: 'android',
      license: 'Apache-2.0',
      source: 'https://s',
    };
    expect(
      manualComponents([entry], (id) => ({ 'Apache-2.0': 'apache' })[id]),
    ).toEqual([{ ...entry, texts: ['apache'] }]);
  });

  it("puts the entry's copyright in place of the placeholder line, and keeps it out of the entry", () => {
    const entry = {
      name: 'Electron',
      group: 'desktop',
      license: 'MIT',
      source: 'https://s',
    };
    const [electron] = manualComponents(
      [{ ...entry, copyright: 'Copyright (c) Electron contributors' }],
      () =>
        'MIT License\n\nCopyright (c) <year> <copyright holders>\n\nPermission…',
    );
    expect(electron).toEqual({
      ...entry,
      texts: [
        'MIT License\n\nCopyright (c) Electron contributors\n\nPermission…',
      ],
    });
  });

  it('names the entry whose licence has no canonical text', () => {
    const entry = {
      name: 'Thing',
      group: 'ios',
      license: 'Zlib',
      source: 'https://s',
    };
    expect(() => manualComponents([entry], () => undefined)).toThrow(
      /Thing.*Zlib/,
    );
  });
});

describe('buildAsset', () => {
  const a = {
    name: 'a',
    version: '2.0.0',
    license: 'MIT',
    group: 'crypto',
    texts: ['same\r\ntext\n'],
  };
  const a1 = { ...a, version: '1.0.0' };
  const b = {
    name: 'b',
    license: 'MIT',
    group: 'android',
    source: 'https://b',
    texts: ['same\ntext', 'other'],
  };

  it('stores identical texts once, under a 12-character id', () => {
    const asset = buildAsset([a, b]);
    expect(Object.values(asset.texts).sort()).toEqual(['other', 'same\ntext']);
    expect(
      Object.keys(asset.texts).every((id) => /^[0-9a-f]{12}$/.test(id)),
    ).toBe(true);
    const [first] = asset.components;
    expect(asset.texts[first.texts[0]]).toBe('same\ntext');
  });

  it('orders components by group, name and version whatever the input order', () => {
    const asset = buildAsset([a, b, a1]);
    expect(
      asset.components.map((c) => `${c.group}/${c.name}/${c.version}`),
    ).toEqual(['android/b/undefined', 'crypto/a/1.0.0', 'crypto/a/2.0.0']);
    expect(JSON.stringify(buildAsset([a1, b, a]))).toBe(JSON.stringify(asset));
  });
});

describe('declaredNativeDependencies', () => {
  let root;
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function tree(files) {
    root = mkdtempSync(join(tmpdir(), 'licences-'));
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    return root;
  }

  it('finds the Maven coordinates in the app, the local plugins and the linked plugin projects', () => {
    tree({
      'android/app/build.gradle': `dependencies {
    implementation fileTree(include: ['*.jar'], dir: 'libs')
    implementation project(':capacitor-android')
    implementation "androidx.core:core-splashscreen:$coreSplashScreenVersion"
    implementation platform('com.google.firebase:firebase-bom:33.0.0')
    testImplementation "junit:junit:$junitVersion"
}`,
      'android/capacitor.settings.gradle': `include ':capacitor-app'
project(':capacitor-app').projectDir = new File('../node_modules/@capacitor/app/android')`,
      'node_modules/@capacitor/app/android/build.gradle': `dependencies {
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:$kotlinxCoroutinesVersion")
    api 'me.leolin:ShortcutBadger:1.1.22@aar'
}`,
      'libs/native/capacitor-push/android/build.gradle': `dependencies {
    implementation "com.google.firebase:firebase-messaging:\${rootProject.ext.firebaseMessagingVersion}"
}`,
    });
    expect(declaredNativeDependencies(root).maven).toEqual([
      'androidx.core:core-splashscreen',
      'com.google.firebase:firebase-bom',
      'com.google.firebase:firebase-messaging',
      'me.leolin:ShortcutBadger',
      'org.jetbrains.kotlinx:kotlinx-coroutines-core',
    ]);
  });

  it('finds the Swift packages of the app, the Xcode project and the linked plugins, except Capacitor itself', () => {
    tree({
      'ios/App/CapApp-SPM/Package.swift': `dependencies: [
        .package(name: "capacitor-ios", path: "../../../node_modules/@capacitor/ios"),
        .package(name: "CapacitorCamera", path: "../../../node_modules/@capacitor/camera"),
        .package(name: "CapawesomeCapacitorBadge", path: "../../../node_modules/@capawesome/capacitor-badge"),
      ]`,
      'node_modules/@capacitor/ios/Package.swift': 'dependencies: []',
      'node_modules/@capacitor/camera/Package.swift': `dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor.git", from: "9.0.0"),
        .package(url: "https://github.com/ionic-team/ion-ios-camera.git", .upToNextMinor(from: "2.0.0"))
      ]`,
      'node_modules/@capawesome/capacitor-badge/Package.swift': `dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", from: "8.0.0")
      ]`,
      'ios/App/App.xcodeproj/project.pbxproj':
        'repositoryURL = "https://github.com/firebase/firebase-ios-sdk";',
    });
    expect(declaredNativeDependencies(root).missing).toEqual([]);
    expect(declaredNativeDependencies(root).swift).toEqual([
      'https://github.com/firebase/firebase-ios-sdk',
      'https://github.com/ionic-team/ion-ios-camera',
    ]);
  });
});

describe('declaredNativeDependencies with a linked project that is not installed', () => {
  it('names the manifests it could not read', () => {
    const root = mkdtempSync(join(tmpdir(), 'licences-'));
    try {
      for (const [path, text] of Object.entries({
        'android/capacitor.settings.gradle':
          "project(':capacitor-app').projectDir = new File('../node_modules/@capacitor/app/android')",
        'ios/App/CapApp-SPM/Package.swift':
          '.package(name: "CapacitorCamera", path: "../../../node_modules/@capacitor/camera"),',
      })) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
      }
      expect(declaredNativeDependencies(root).missing).toEqual([
        'node_modules/@capacitor/app/android/build.gradle',
        'node_modules/@capacitor/camera/Package.swift',
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('declaredNativeDependencies with other ways to declare a library', () => {
  it('reads release and runtime configurations and map notation, and names what it cannot read', () => {
    const root = mkdtempSync(join(tmpdir(), 'licences-'));
    try {
      for (const [path, text] of Object.entries({
        'android/app/build.gradle': `dependencies {
    runtimeOnly "com.a:runtime:1.0"
    releaseImplementation 'com.a:release:1.0'
    implementation group: 'com.a', name: 'mapped', version: '1.0'
    debugImplementation 'com.a:debug:1.0'
    androidTestImplementation 'com.a:test:1.0'
    implementation libs.androidx.core
    implementation project(':capacitor-android')
    implementation fileTree(include: ['*.jar'], dir: 'libs')
}`,
        'ios/App/CapApp-SPM/Package.swift':
          '.package(name: "Named", url: "https://github.com/x/named.git", from: "1.0.0"),',
      })) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
      }
      const declared = declaredNativeDependencies(root);
      expect(declared.maven).toEqual([
        'com.a:mapped',
        'com.a:release',
        'com.a:runtime',
      ]);
      expect(declared.swift).toEqual(['https://github.com/x/named']);
      expect(declared.unreadable).toEqual([
        'android/app/build.gradle: implementation libs.androidx.core',
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('checkProblems', () => {
  const manual = [
    {
      name: 'androidx.core:core',
      group: 'android',
      license: 'Apache-2.0',
      source: 'https://a',
    },
    {
      name: 'capacitor-swift-pm',
      group: 'ios',
      license: 'MIT',
      source: 'https://github.com/x/pm',
    },
  ];
  const declared = {
    maven: ['androidx.core:core'],
    swift: ['https://github.com/x/pm'],
  };
  const asset = buildAsset(manualComponents(manual, () => 'text'));
  const fresh = `${JSON.stringify(asset)}\n`;

  it('passes when the asset is fresh and every declared dependency has an entry', () => {
    expect(
      checkProblems({ committed: fresh, fresh, declared, manual }),
    ).toEqual([]);
  });

  it('reports a committed asset that differs from a fresh build', () => {
    expect(
      checkProblems({ committed: '{}\n', fresh, declared, manual }),
    ).toEqual(['stale: run node scripts/third-party-licenses.mjs']);
  });

  it('reports each declared dependency without a hand-kept entry', () => {
    const more = {
      maven: ['androidx.core:core', 'com.new:lib'],
      swift: ['https://github.com/x/other', 'https://github.com/x/pm'],
    };
    expect(
      checkProblems({ committed: fresh, fresh, declared: more, manual }),
    ).toEqual([
      'missing entry: com.new:lib',
      'missing entry: https://github.com/x/other',
    ]);
  });

  it('reports a text that still has its placeholder copyright line', () => {
    const template = buildAsset(
      manualComponents(
        manual,
        () =>
          'MIT License\n\nCopyright (c) <year> <copyright holders>\n\nPermission…',
      ),
    );
    const stale = `${JSON.stringify(template)}\n`;
    expect(
      checkProblems({ committed: stale, fresh: stale, declared, manual }),
    ).toEqual([
      'placeholder copyright: androidx.core:core',
      'placeholder copyright: capacitor-swift-pm',
    ]);
  });

  it('reports a linked native project whose manifest is not there', () => {
    const gone = {
      ...declared,
      missing: ['node_modules/@capacitor/app/android/build.gradle'],
    };
    expect(
      checkProblems({ committed: fresh, fresh, declared: gone, manual }),
    ).toEqual([
      'missing manifest: node_modules/@capacitor/app/android/build.gradle',
    ]);
  });

  it('reports a dependency line it cannot read and a hand-kept entry nothing declares', () => {
    const odd = {
      maven: [],
      swift: ['https://github.com/x/pm'],
      unreadable: ['android/app/build.gradle: implementation libs.x'],
    };
    expect(
      checkProblems({ committed: fresh, fresh, declared: odd, manual }),
    ).toEqual([
      'unreadable dependency: android/app/build.gradle: implementation libs.x',
      'unused entry: androidx.core:core',
    ]);
  });

  it.each([
    'Copyright <year> <owner>',
    'Copyright (C) <YEAR> <AUTHOR>',
    'Copyright © [year] [fullname]',
  ])('reports the placeholder line "%s"', (line) => {
    const template = `${JSON.stringify(buildAsset(manualComponents(manual, () => `Licence\n\n${line}\n\nText`)))}\n`;
    expect(
      checkProblems({ committed: template, fresh: template, declared, manual }),
    ).toEqual([
      'placeholder copyright: androidx.core:core',
      'placeholder copyright: capacitor-swift-pm',
    ]);
  });

  it('accepts the appendix of the Apache licence', () => {
    const appendix = `${JSON.stringify(
      buildAsset(
        manualComponents(
          manual,
          () =>
            'Apache License\n\nCopyright [yyyy] [name of copyright owner]\n',
        ),
      ),
    )}\n`;
    expect(
      checkProblems({ committed: appendix, fresh: appendix, declared, manual }),
    ).toEqual([]);
  });

  it('reports a component with no licence or no text', () => {
    const broken = `${JSON.stringify({
      texts: {},
      components: [{ name: 'bare', license: '', group: 'crypto', texts: [] }],
    })}\n`;
    expect(
      checkProblems({ committed: broken, fresh: broken, declared, manual }),
    ).toEqual(['empty licence: bare', 'empty text: bare']);
  });
});
