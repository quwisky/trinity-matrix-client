# Trinity desktop packaging

Use the [desktop guide](../../../apps/docs-developers/src/content/docs/platforms/electron.md) for local build,
sync, launch, debug, package, and host prerequisites. Use
[CI and releases](../../../docs-internal/maintenance/ci-and-releases.md#releases) for
versioning, release verification, artifacts, signing names, draft review, and
publication authorization.

## Package the existing shell

The committed [`electron-builder.yml`](../../../electron/electron-builder.yml)
packages Linux AppImage and deb artifacts, macOS dmg and zip artifacts, and a
Windows NSIS executable. [`electron-builder.config.ts`](../../../electron/electron-builder.config.ts)
selects it by release channel; a `-next` version merges
[`electron-builder.next.yml`](../../../electron/electron-builder.next.yml) onto it to
package Trinity Chat Next. Always pass `--config electron-builder.config.ts` (the `package*`
scripts do). The release workflow builds those desktop artifacts with publishing
disabled, then creates or updates a draft GitHub release.

Before changing packaging:

1. Trace the Nx-owned desktop command and the Electron builder configuration.
2. Keep the shared production renderer and desktop shell contract intact; a
   package is not proof that every browser or native journey passed.
3. For macOS signing or notarization, follow the desktop guide and release
   guide. Use configured secret names only; never document or log credential
   values.
4. Inspect the produced artifact and architecture on its target before making a
   distribution claim. Record unavailable host or signing prerequisites.

The `publish` block in `electron-builder.yml` only makes electron-builder write the
update metadata (`app-update.yml` in the app, `latest-*.yml` or `next-*.yml` beside the
artifacts) that the macOS app and the AppImage update themselves from; see
[data and updates](../../../apps/docs-developers/src/content/docs/platforms/electron.md#data-updates).
electron-builder itself uploads nothing, and Windows has no update channel until its
installer is signed. There is no mobile-store delivery in this shell. Do not advertise
one or add a generic release recipe without an accepted, source-backed change.
