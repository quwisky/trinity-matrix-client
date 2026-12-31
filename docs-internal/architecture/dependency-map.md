# Generated architecture dependency map

<!-- Generated internally by `pnpm architecture:map`; do not edit by hand. -->

This snapshot contains **89 Nx projects** and **406 dependencies**. No project cycles detected.

## Target dependency direction

```mermaid
flowchart LR
  app[role:app] --> application[role:application]
  app --> capability[role:capability]
  app --> kernel[role:kernel]
  app --> adapter[role:adapter]
  app --> design[role:design-system]
  application --> capability
  application --> kernel
  application --> adapter
  application --> design
  capability --> kernel
  capability --> adapter
  capability --> design
  adapter --> kernel
  design --> kernel
  design --> adapter
```

Capability-to-capability dependencies are valid only inside the same named capability. Cross-capability workflows belong in `role:application` projects.

## Role rules

| Source role          | Projects | May depend on                                                                                          |
| -------------------- | -------: | ------------------------------------------------------------------------------------------------------ |
| `role:app`           |        5 | `role:app`, `role:application`, `role:capability`, `role:kernel`, `role:adapter`, `role:design-system` |
| `role:application`   |        9 | `role:application`, `role:capability`, `role:kernel`, `role:adapter`, `role:design-system`             |
| `role:capability`    |       19 | `role:capability`, `role:kernel`, `role:adapter`, `role:design-system`                                 |
| `role:kernel`        |        8 | `role:kernel`                                                                                          |
| `role:adapter`       |       13 | `role:adapter`, `role:kernel`                                                                          |
| `role:design-system` |       19 | `role:design-system`, `role:kernel`, `role:adapter`                                                    |

## Frozen dependency exceptions

The validator compares this table to the live Nx graph exactly. A new edge or a stale exception fails the check.

| Source | Target | Removal issue | Reason |
| ------ | ------ | ------------- | ------ |

## Multi-capability migration projects

The validator compares each project's complete capability set to this ledger.

| Project | Frozen capabilities | Removal issue | Reason |
| ------- | ------------------- | ------------- | ------ |

## Public entrypoints

Every classified library has exactly one explicit primary entrypoint. Additional entrypoints are temporary, exact exceptions with removal issues.

| Project                           | Primary alias                              | Target                                                |
| --------------------------------- | ------------------------------------------ | ----------------------------------------------------- |
| `application-appearance`          | `@trinity/application/appearance`          | `./libs/application/appearance/src/index.ts`          |
| `application-badge`               | `@trinity/application/badge`               | `./libs/application/badge/src/index.ts`               |
| `application-runtime`             | `@trinity/application/runtime`             | `./libs/application/runtime/src/index.ts`             |
| `application-search`              | `@trinity/application/search`              | `./libs/application/search/src/index.ts`              |
| `application-workspace`           | `@trinity/application/workspace`           | `./libs/application/workspace/src/index.ts`           |
| `native-capacitor-app-lock`       | `@trinity/capacitor-app-lock`              | `./libs/native/capacitor-app-lock/src/index.ts`       |
| `native-capacitor-auth-session`   | `@trinity/capacitor-auth-session`          | `./libs/native/capacitor-auth-session/src/index.ts`   |
| `native-capacitor-push`           | `@trinity/capacitor-push`                  | `./libs/native/capacitor-push/src/index.ts`           |
| `components-controls`             | `@trinity/components/controls`             | `./libs/components/controls/src/index.ts`             |
| `components-foundations`          | `@trinity/components/foundations`          | `./libs/components/foundations/src/index.ts`          |
| `components-generic-content`      | `@trinity/components/generic-content`      | `./libs/components/generic-content/src/index.ts`      |
| `components-navigation-layout`    | `@trinity/components/navigation-layout`    | `./libs/components/navigation-layout/src/index.ts`    |
| `components-overlay`              | `@trinity/components/overlay`              | `./libs/components/overlay/src/index.ts`              |
| `native-crypto-backend`           | `@trinity/crypto-backend`                  | `./libs/native/crypto-backend/src/index.ts`           |
| `data-access-accounts`            | `@trinity/data-access/accounts`            | `./libs/data-access/accounts/src/index.ts`            |
| `data-access-app-lock`            | `@trinity/data-access/app-lock`            | `./libs/data-access/app-lock/src/index.ts`            |
| `data-access-auth`                | `@trinity/data-access/auth`                | `./libs/data-access/auth/src/index.ts`                |
| `data-access-calls`               | `@trinity/data-access/calls`               | `./libs/data-access/calls/src/index.ts`               |
| `data-access-contact-addresses`   | `@trinity/data-access/contact-addresses`   | `./libs/data-access/contact-addresses/src/index.ts`   |
| `data-access-discovery`           | `@trinity/data-access/discovery`           | `./libs/data-access/discovery/src/index.ts`           |
| `data-access-gif`                 | `@trinity/data-access/gif`                 | `./libs/data-access/gif/src/index.ts`                 |
| `data-access-homeserver`          | `@trinity/data-access/homeserver`          | `./libs/data-access/homeserver/src/index.ts`          |
| `data-access-identity`            | `@trinity/data-access/identity`            | `./libs/data-access/identity/src/index.ts`            |
| `data-access-matrix-client`       | `@trinity/data-access/matrix-client`       | `./libs/data-access/matrix-client/src/index.ts`       |
| `data-access-media`               | `@trinity/data-access/media`               | `./libs/data-access/media/src/index.ts`               |
| `data-access-notifications`       | `@trinity/data-access/notifications`       | `./libs/data-access/notifications/src/index.ts`       |
| `data-access-room-administration` | `@trinity/data-access/room-administration` | `./libs/data-access/room-administration/src/index.ts` |
| `data-access-room-library`        | `@trinity/data-access/room-library`        | `./libs/data-access/room-library/src/index.ts`        |
| `data-access-server-admin`        | `@trinity/data-access/server-admin`        | `./libs/data-access/server-admin/src/index.ts`        |
| `data-access-timeline`            | `@trinity/data-access/timeline`            | `./libs/data-access/timeline/src/index.ts`            |
| `data-access-trust`               | `@trinity/data-access/trust`               | `./libs/data-access/trust/src/index.ts`               |
| `data-access-whats-new`           | `@trinity/data-access/whats-new`           | `./libs/data-access/whats-new/src/index.ts`           |
| `data-access-widgets`             | `@trinity/data-access/widgets`             | `./libs/data-access/widgets/src/index.ts`             |
| `feature-auth`                    | `@trinity/feature/auth`                    | `./libs/feature/auth/src/index.ts`                    |
| `feature-crypto`                  | `@trinity/feature/crypto`                  | `./libs/feature/crypto/src/index.ts`                  |
| `feature-rooms`                   | `@trinity/feature/rooms`                   | `./libs/feature/rooms/src/index.ts`                   |
| `feature-server-admin`            | `@trinity/feature/server-admin`            | `./libs/feature/server-admin/src/index.ts`            |
| `feature-settings`                | `@trinity/feature/settings`                | `./libs/feature/settings/src/index.ts`                |
| `feature-whats-new`               | `@trinity/feature/whats-new`               | `./libs/feature/whats-new/src/index.ts`               |
| `avatar`                          | `@trinity/helm/avatar`                     | `./libs/spartan/avatar/src/index.ts`                  |
| `button`                          | `@trinity/helm/button`                     | `./libs/spartan/button/src/index.ts`                  |
| `card`                            | `@trinity/helm/card`                       | `./libs/spartan/card/src/index.ts`                    |
| `dropdown-menu`                   | `@trinity/helm/dropdown-menu`              | `./libs/spartan/dropdown-menu/src/index.ts`           |
| `label`                           | `@trinity/helm/label`                      | `./libs/spartan/label/src/index.ts`                   |
| `progress`                        | `@trinity/helm/progress`                   | `./libs/spartan/progress/src/index.ts`                |
| `select`                          | `@trinity/helm/select`                     | `./libs/spartan/select/src/index.ts`                  |
| `sonner`                          | `@trinity/helm/sonner`                     | `./libs/spartan/sonner/src/index.ts`                  |
| `spinner`                         | `@trinity/helm/spinner`                    | `./libs/spartan/spinner/src/index.ts`                 |
| `tooltip`                         | `@trinity/helm/tooltip`                    | `./libs/spartan/tooltip/src/index.ts`                 |
| `utils`                           | `@trinity/helm/utils`                      | `./libs/spartan/utils/src/index.ts`                   |
| `platform-native`                 | `@trinity/platform-native`                 | `./libs/platform-native/src/index.ts`                 |
| `runtime-host`                    | `@trinity/runtime/host`                    | `./libs/runtime/host/src/index.ts`                    |
| `runtime-i18n`                    | `@trinity/runtime/i18n`                    | `./libs/runtime/i18n/src/index.ts`                    |
| `runtime-i18n-testing`            | `@trinity/runtime/i18n-testing`            | `./libs/runtime/i18n-testing/src/index.ts`            |
| `runtime-preferences`             | `@trinity/runtime/preferences`             | `./libs/runtime/preferences/src/index.ts`             |
| `projection-runtime`              | `@trinity/runtime/projection`              | `./libs/runtime/projection/src/index.ts`              |
| `testing`                         | `@trinity/testing`                         | `./libs/testing/src/index.ts`                         |
| `theme-foundation`                | `@trinity/theme-foundation`                | `./libs/theme-foundation/src/index.ts`                |
| `util-matrix`                     | `@trinity/util/matrix`                     | `./libs/util/matrix/src/index.ts`                     |
| `util-ui`                         | `@trinity/util/ui`                         | `./libs/util/ui/src/index.ts`                         |

| Secondary alias | Target | Removal issue | Reason |
| --------------- | ------ | ------------- | ------ |

## Final contraction

The contract is in the `contracted` phase. Classification exceptions, secondary entrypoints, multi-capability projects, dependency exceptions, and migration source baselines must remain empty; the validator rejects any reintroduction.

## Project classifications

| Nx project                          | Root                                     | Architecture metadata                              | Direct dependencies |
| ----------------------------------- | ---------------------------------------- | -------------------------------------------------- | ------------------: |
| `application-appearance`            | `libs/application/appearance`            | role:application; capability:design-system         |                   5 |
| `application-badge`                 | `libs/application/badge`                 | role:application; capability:badge                 |                   3 |
| `application-runtime`               | `libs/application/runtime`               | role:application; capability:runtime               |                  34 |
| `application-search`                | `libs/application/search`                | role:application; capability:search                |                   5 |
| `application-workspace`             | `libs/application/workspace`             | role:application; capability:workspace             |                   9 |
| `avatar`                            | `libs/spartan/avatar`                    | role:design-system; capability:design-system       |                   0 |
| `button`                            | `libs/spartan/button`                    | role:design-system; capability:design-system       |                   1 |
| `card`                              | `libs/spartan/card`                      | role:design-system; capability:design-system       |                   1 |
| `components-controls`               | `libs/components/controls`               | role:design-system; capability:design-system       |                  10 |
| `components-foundations`            | `libs/components/foundations`            | role:design-system; capability:design-system       |                   1 |
| `components-generic-content`        | `libs/components/generic-content`        | role:design-system; capability:design-system       |                  12 |
| `components-navigation-layout`      | `libs/components/navigation-layout`      | role:design-system; capability:design-system       |                   7 |
| `components-overlay`                | `libs/components/overlay`                | role:design-system; capability:design-system       |                  10 |
| `components-storybook-host`         | `libs/components/storybook-host`         | role:design-system; capability:design-system       |                   2 |
| `data-access-accounts`              | `libs/data-access/accounts`              | role:capability; capability:accounts               |                   4 |
| `data-access-app-lock`              | `libs/data-access/app-lock`              | role:capability; capability:app-lock               |                   4 |
| `data-access-auth`                  | `libs/data-access/auth`                  | role:capability; capability:accounts               |                   7 |
| `data-access-calls`                 | `libs/data-access/calls`                 | role:capability; capability:conversations          |                   4 |
| `data-access-contact-addresses`     | `libs/data-access/contact-addresses`     | role:capability; capability:accounts               |                   2 |
| `data-access-discovery`             | `libs/data-access/discovery`             | role:capability; capability:discovery              |                   3 |
| `data-access-gif`                   | `libs/data-access/gif`                   | role:capability; capability:conversations          |                   3 |
| `data-access-homeserver`            | `libs/data-access/homeserver`            | role:capability; capability:discovery              |                   2 |
| `data-access-identity`              | `libs/data-access/identity`              | role:capability; capability:identity               |                   5 |
| `data-access-matrix-client`         | `libs/data-access/matrix-client`         | role:adapter; capability:matrix-runtime            |                   5 |
| `data-access-media`                 | `libs/data-access/media`                 | role:adapter; capability:media                     |                   2 |
| `data-access-notifications`         | `libs/data-access/notifications`         | role:capability; capability:notifications          |                  11 |
| `data-access-room-administration`   | `libs/data-access/room-administration`   | role:capability; capability:room-administration    |                   7 |
| `data-access-room-library`          | `libs/data-access/room-library`          | role:capability; capability:room-library           |                   9 |
| `data-access-server-admin`          | `libs/data-access/server-admin`          | role:capability; capability:server-administration  |                   5 |
| `data-access-timeline`              | `libs/data-access/timeline`              | role:capability; capability:conversations          |                   9 |
| `data-access-trust`                 | `libs/data-access/trust`                 | role:capability; capability:trust                  |                   7 |
| `data-access-whats-new`             | `libs/data-access/whats-new`             | role:capability; capability:whats-new              |                   1 |
| `data-access-widgets`               | `libs/data-access/widgets`               | role:capability; capability:conversations          |                   3 |
| `docs-developers`                   | `apps/docs-developers`                   | unmanaged tooling/test                             |                   1 |
| `docs-e2e`                          | `e2e/docs`                               | unmanaged tooling/test                             |                   0 |
| `docs-site`                         | `tools/docs`                             | unmanaged tooling/test                             |                   0 |
| `docs-users`                        | `apps/docs-users`                        | unmanaged tooling/test                             |                   1 |
| `dropdown-menu`                     | `libs/spartan/dropdown-menu`             | role:design-system; capability:design-system       |                   1 |
| `feature-auth`                      | `libs/feature/auth`                      | role:capability; capability:accounts               |                  15 |
| `feature-crypto`                    | `libs/feature/crypto`                    | role:capability; capability:trust                  |                  12 |
| `feature-rooms`                     | `libs/feature/rooms`                     | role:application; capability:workspace             |                  29 |
| `feature-server-admin`              | `libs/feature/server-admin`              | role:application; capability:server-administration |                  16 |
| `feature-settings`                  | `libs/feature/settings`                  | role:application; capability:settings              |                  31 |
| `feature-whats-new`                 | `libs/feature/whats-new`                 | role:application; capability:whats-new             |                   7 |
| `label`                             | `libs/spartan/label`                     | role:design-system; capability:design-system       |                   1 |
| `native-capacitor-app-lock`         | `libs/native/capacitor-app-lock`         | role:adapter; capability:host                      |                   0 |
| `native-capacitor-app-lock-android` | `libs/native/capacitor-app-lock/android` | role:adapter; capability:host                      |                   0 |
| `native-capacitor-app-lock-ios`     | `libs/native/capacitor-app-lock/ios`     | role:adapter; capability:host                      |                   0 |
| `native-capacitor-auth-session`     | `libs/native/capacitor-auth-session`     | role:adapter; capability:host                      |                   0 |
| `native-capacitor-auth-session-ios` | `libs/native/capacitor-auth-session/ios` | role:adapter; capability:host                      |                   0 |
| `native-capacitor-crypto-android`   | `libs/native/capacitor-crypto/android`   | role:adapter; capability:host                      |                   0 |
| `native-capacitor-crypto-ios`       | `libs/native/capacitor-crypto`           | role:adapter; capability:host                      |                   0 |
| `native-capacitor-push`             | `libs/native/capacitor-push`             | role:adapter; capability:host                      |                   0 |
| `native-capacitor-push-android`     | `libs/native/capacitor-push/android`     | role:adapter; capability:host                      |                   0 |
| `native-capacitor-push-ios`         | `libs/native/capacitor-push/ios`         | role:adapter; capability:host                      |                   0 |
| `native-crypto-backend`             | `libs/native/crypto-backend`             | role:kernel; capability:shared                     |                   0 |
| `platform-native`                   | `libs/platform-native`                   | role:adapter; capability:host                      |                  12 |
| `progress`                          | `libs/spartan/progress`                  | role:design-system; capability:design-system       |                   1 |
| `projection-runtime`                | `libs/runtime/projection`                | role:kernel; capability:shared                     |                   0 |
| `runtime-host`                      | `libs/runtime/host`                      | role:kernel; capability:host                       |                   0 |
| `runtime-i18n`                      | `libs/runtime/i18n`                      | role:kernel; capability:i18n                       |                   2 |
| `runtime-i18n-testing`              | `libs/runtime/i18n-testing`              | role:kernel; capability:i18n                       |                   1 |
| `runtime-preferences`               | `libs/runtime/preferences`               | role:kernel; capability:preferences                |                   0 |
| `scripts`                           | `scripts`                                | unmanaged tooling/test                             |                  10 |
| `select`                            | `libs/spartan/select`                    | role:design-system; capability:design-system       |                   1 |
| `site`                              | `apps/site`                              | unmanaged tooling/test                             |                   0 |
| `sonner`                            | `libs/spartan/sonner`                    | role:design-system; capability:design-system       |                   2 |
| `spartan-tests`                     | `libs/spartan/tests`                     | role:design-system; capability:design-system       |                   4 |
| `spinner`                           | `libs/spartan/spinner`                   | role:design-system; capability:design-system       |                   1 |
| `testing`                           | `libs/testing`                           | unmanaged tooling/test                             |                   0 |
| `theme-foundation`                  | `libs/theme-foundation`                  | role:kernel; capability:design-system              |                   0 |
| `tooltip`                           | `libs/spartan/tooltip`                   | role:design-system; capability:design-system       |                   1 |
| `trinity`                           | `apps/trinity`                           | role:app; capability:composition                   |                  13 |
| `trinity-android`                   | `android`                                | role:app; capability:composition                   |                   4 |
| `trinity-desktop`                   | `electron`                               | role:app; capability:composition                   |                   1 |
| `trinity-e2e`                       | `e2e`                                    | unmanaged tooling/test                             |                   2 |
| `trinity-e2e-browser`               | `e2e/browser`                            | unmanaged tooling/test                             |                   6 |
| `trinity-e2e-components`            | `e2e/components`                         | unmanaged tooling/test                             |                   7 |
| `trinity-e2e-electron`              | `e2e/electron`                           | unmanaged tooling/test                             |                   3 |
| `trinity-e2e-mobile`                | `e2e/mobile`                             | unmanaged tooling/test                             |                   4 |
| `trinity-e2e-protocol`              | `e2e/protocol`                           | unmanaged tooling/test                             |                   4 |
| `trinity-e2e-support`               | `e2e/support`                            | unmanaged tooling/test                             |                   1 |
| `trinity-e2e-web`                   | `e2e/web`                                | unmanaged tooling/test                             |                   6 |
| `trinity-ios`                       | `ios`                                    | role:app; capability:composition                   |                   5 |
| `trinity-site-shots`                | `e2e/site-shots`                         | unmanaged tooling/test                             |                   5 |
| `trinity-web-container`             | `container`                              | role:app; capability:composition                   |                   1 |
| `util-matrix`                       | `libs/util/matrix`                       | role:kernel; capability:shared                     |                   1 |
| `util-ui`                           | `libs/util/ui`                           | role:design-system; capability:design-system       |                   1 |
| `utils`                             | `libs/spartan/utils`                     | role:design-system; capability:design-system       |                   0 |
