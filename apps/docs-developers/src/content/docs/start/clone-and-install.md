---
title: Clone and install
description: Create a Trinity checkout and install its pinned workspace dependencies.
audience: developer
contentChannel: develop
canonicalTopic: start-clone-install
pageType: tutorial
platforms: [web, desktop, android, ios]
---

The root workspace uses pnpm. Its member packages are the local Capacitor plugins under `libs/native/` (`capacitor-push`, `capacitor-app-lock`, `capacitor-auth-session`, `capacitor-crypto`), which `pnpm install` links so native synchronization can find them, and `libs/native/crypto-backend`, which an override links in place of the Matrix crypto WASM package. Electron deliberately keeps a separate dependency tree and is installed only for desktop work.

## Create the checkout {#create-checkout}

```bash
git clone https://github.com/quwisky/trinity-matrix-client.git
cd trinity-matrix-client
corepack enable
pnpm install
```

A successful install completes without the pnpm-only guard, an unsupported Node message, or a blocked required build script. Keep the generated `pnpm-lock.yaml` change only when dependency work intentionally changed it.

## Confirm the workspace {#confirm-workspace}

Ask Nx for the application rather than relying on a folder name:

```bash
pnpm nx show project trinity --json
pnpm nx show projects
```

The first command should resolve an application whose production build writes the shared web bundle to `www/`. The second shows the live project names that commands accept.

## Install desktop dependencies only when needed {#desktop-install}

```bash
pnpm electron:install
```

Do not add `electron/` to the pnpm workspace. Its package manifest and lockfile belong to the desktop host.

Continue with [Run Trinity Chat](../run-trinity/).
