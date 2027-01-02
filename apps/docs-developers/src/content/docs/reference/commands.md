---
title: Commands
description: Canonical commands for inspecting, building, testing, and running Trinity projects.
audience: developer
contentChannel: develop
canonicalTopic: reference-commands
pageType: reference
platforms: [web, desktop, android, ios]
---

Run Nx through pnpm so the workspace wrapper and pinned CLI are used.

## Workspace {#workspace-commands}

| Command                   | Purpose                                         |
| ------------------------- | ----------------------------------------------- |
| `pnpm start`              | Serve the web application                       |
| `pnpm build`              | Build the production renderer to `www/`         |
| `pnpm test`               | Run all Nx test targets                         |
| `pnpm lint`               | Run all Nx lint targets                         |
| `pnpm stylelint`          | Check CSS and SCSS                              |
| `pnpm stylelint:ratchet`  | Lower the stylelint allow-list after a fix      |
| `pnpm format:check`       | Check formatting                                |
| `pnpm architecture:check` | Check architecture, host, UI, and E2E contracts |
| `pnpm i18n:check`         | Check translation keys and community messages   |
| `pnpm storybook`          | Serve the public-component Storybook            |
| `pnpm emoji:generate`     | Rewrite the picker's data from `emojibase-data` |

## Inspect and focus {#inspect-focus}

```bash
pnpm nx show project <project-name> --json
pnpm nx show projects
pnpm nx test <project-name> -- <file-or-pattern>
pnpm nx run-many -t typecheck
pnpm nx affected -t lint test
```

Inspect targets before forwarding runner-specific arguments.

## Hosts and journeys {#host-journeys}

| Command                                     | Purpose                                                             |
| ------------------------------------------- | ------------------------------------------------------------------- |
| `pnpm electron:start`                       | Build and launch Electron                                           |
| `pnpm electron:verify`                      | Check the Electron host contract                                    |
| `pnpm android:run`                          | Build, sync, and launch Android                                     |
| `pnpm ios:run`                              | Build, sync, and launch iOS                                         |
| `pnpm nx run trinity-android:verify-native` | Sync Android and run its JVM unit tests, the push plugin's included |
| `pnpm nx run trinity-ios:test-push`         | Run the push plugin's `TrinityPush` XCTests (macOS)                 |
| `pnpm e2e:browser`                          | Run canonical browser journeys with the disposable homeserver       |
| `pnpm e2e:components`                       | Run component browser suites                                        |
| `pnpm e2e:all`                              | Run every available registered E2E suite                            |
| `pnpm e2e:site-shots`                       | Capture the landing-page scenes into `dist/site-shots`              |

Homeserver-backed commands share fixed ports and run sequentially. See the relevant [testing strategy](../../testing/testing-strategy/) or platform guide before interpreting a result.
