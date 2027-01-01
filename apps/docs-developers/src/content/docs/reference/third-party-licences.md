---
title: Third-party licences
description: Where the licence list in Settings › About comes from, how to regenerate it, and how to add an entry by hand.
audience: developer
contentChannel: develop
canonicalTopic: reference-third-party-licences
pageType: reference
platforms: [web, desktop, android, ios]
---

Settings › About lists the software Trinity Chat ships and each licence text. The list is read from
three files in the renderer bundle, all loaded only when About opens.

| File                            | Covers                                                       | Produced by                                                  |
| ------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ |
| `3rdpartylicenses.txt`          | JavaScript packages in the bundle (group App)                | The Angular production build. Development builds omit it.    |
| `assets/licences/packages.json` | Version and source link of those packages                    | `scripts/gen-licence-packages.mjs`, before build and serve   |
| `assets/licences/native.json`   | Rust crates, native npm packages, Gradle and Swift libraries | `scripts/third-party-licenses.mjs`; committed                |
| `assets/licences/trinity.txt`   | Trinity's own licence                                        | A copy of the root `LICENSE`; a contract test keeps it equal |

`packages.json` is git-ignored. `native.json` is committed because producing it needs cargo,
which the web build does not have.

## What `native.json` contains {#native-licence-data}

- **Rust crates** (group Encryption library): the registry crates the library links on its
  Android and iOS targets, as `cargo tree -e normal --all-features --target <target>` lists
  them. Build scripts' and tests' own dependencies are left out. Each crate carries the
  licence, copyright and notice files from its directory. A crate that ships none gets the
  canonical text of each licence it declares.
- **Native npm packages** (groups Android and iOS): the root `dependencies` named
  `@capacitor/*`, `@capgo/capacitor-*` or `@capawesome/capacitor-*` that have native code,
  with their own `LICENSE`.
- **Hand-kept entries**: `native/third-party/manual.json`, for what no tool can read here:
  Gradle and Swift Package libraries, Electron, Chromium, and the emoji data (group App), which
  is copied from `emojibase-data` and so is not a package in the bundle.

## Regenerate {#regenerate-licence-data}

Run this after a change to `native/crypto/Cargo.lock`, a native plugin version, or
`manual.json`, and commit the result:

```bash
node scripts/third-party-licenses.mjs
```

On a Renovate pull request for a native plugin, `scripts/sync-native-plugin-paths.mjs` has already
updated the version. Regenerate there only when the check reports the list as stale.

## Add a hand-kept entry {#hand-kept-licence-entry}

Add an object to `native/third-party/manual.json`:

```json
{
  "name": "androidx.core:core",
  "group": "android",
  "license": "Apache-2.0",
  "source": "https://android.googlesource.com/platform/frameworks/support"
}
```

- `name`: for a Gradle library, exactly its `group:artifact` coordinate. For a Swift
  package, its repository name.
- `source`: for a Swift package, exactly its URL without `.git`. The check matches on it.
- `license`: an id with a text in `native/third-party/texts/<id>.txt`. Add the text from the
  [SPDX licence list](https://spdx.org/licenses/) when the id is new.
- `copyright`: replaces the placeholder copyright line of the MIT and BSD texts. Required for
  those licences; the check reports a text that still has the placeholder.

A Rust crate whose text still has a template copyright line (the canonical text of a crate
that ships no licence file, or its own unfilled file) gets the real line from
`native/third-party/crate-copyrights.json`, keyed by crate name. Quote the crate's own notice
where it has one. Ruma publishes none, so its entry names the Ruma contributors.

A crate that needs several licences at once (`A AND B`) must ship at least that many licence
files. When one file holds them all, read it and add the crate's name to
`native/third-party/combined-licence-crates.json`. The generator stops, naming the crate,
until then. It also stops on an entry in either file that no longer does anything.

Then regenerate.

## The check {#licence-check}

The "Native crypto (Rust)" CI job runs `node scripts/third-party-licenses.mjs --check`. It
prints one line per problem and fails:

| Line                                               | Meaning                                                                                                                                                     |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stale: run node scripts/third-party-licenses.mjs` | The committed file differs from a fresh generation.                                                                                                         |
| `missing entry: <coordinate or URL>`               | A native build file declares a library that `manual.json` does not have.                                                                                    |
| `empty licence: <name>`, `empty text: <name>`      | A component has no licence id or no text.                                                                                                                   |
| `placeholder copyright: <name>`                    | A canonical MIT or BSD text still has its `<year>` line; add a `copyright`.                                                                                 |
| `missing manifest: <path>`                         | A plugin project that Capacitor links has no `build.gradle` or `Package.swift` where the check looks; run `pnpm install`, or teach the scan the new layout. |
| `unreadable dependency: <file>: <line>`            | A dependency line the scan cannot turn into a coordinate, such as a version catalog reference.                                                              |
| `unused entry: <name>`                             | A hand-kept Android or iOS entry that no build file declares any more; remove it.                                                                           |

The check reads `implementation`, `api`, `runtimeOnly` and `release…` lines in `android/app/build.gradle`, in
`libs/native/*/android/build.gradle` and in the plugin projects that
`android/capacitor.settings.gradle` links, and the Swift packages in
`ios/App/CapApp-SPM/Package.swift`, the plugin packages it links, and the Xcode project. It skips
Capacitor's own Swift package (`capacitor` and `capacitor-swift-pm`): `cap sync` points every plugin
at `@capacitor/ios`, which the npm list covers.

Renovate does not regenerate the file. A dependency update that changes the data fails the
check until someone runs the generator on that branch.

## Not listed yet {#licences-not-listed}

- The Rust crates that ship only inside `@matrix-org/matrix-sdk-crypto-wasm` (web and
  desktop). That package's own entry and source link cover them for now.
- Transitive Maven and Swift dependencies. Only what the build files declare directly is
  listed.
