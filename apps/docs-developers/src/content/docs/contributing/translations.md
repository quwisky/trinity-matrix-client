---
title: Translations
description: Move a feature's text into translation files, write messages translators can work with, check the result, set up Weblate and add a language.
audience: developer
contentChannel: develop
canonicalTopic: contributing-translations
pageType: how-to
platforms: [web, desktop, android, ios]
---

Trinity shows text through [Transloco](https://jsverse.gitbook.io/transloco). English is the source language. Features are converted one at a time; the sign-in, registration and password reset screens (`libs/feature/auth`) are the worked example for the steps below.

## Where the files live {#files}

Each scope has a folder under `apps/trinity/src/assets/i18n/<scope>/` with one `<language>.json` per language. `common` holds text used across the app. Every other folder is a feature scope, such as `settings` or `auth`, loaded when that feature first renders. A scope name is one word or camelCase, such as `roomSettings`, because it is also the first part of each key. Add a new scope to `I18N_SCOPES` in `@trinity/runtime/i18n` as well.

The service worker prefetches every `en.json`, so English works offline. Other languages are fetched the first time they are used. When a dropped connection or a server error stops a scope file, the chosen language stays. The English file is asked for twice more, after one and two seconds, and again when a view that needs it next opens. Another language's file is asked for once more, after one second; if that fails too, the scope reads in English until the app is reloaded. Hungarian (`hu`) ships in the repository beside English and is offered in the app.

The Electron main process has no Transloco. Its menus, tray, dialogs and notifications read `electron/src/i18n/<language>.json` through `t(key, params)` in `electron/src/i18n.ts`: one flat file per language with `{name}` parameters only, shown in the operating system's language (not the one chosen in the app) with English as the fallback, covered by `pnpm i18n:check`, and a new language is also one entry in `catalogues` there.

Text that native code shows while the app is closed lives outside these files: Android push notifications in `libs/native/capacitor-push/android/src/main/res/values/strings.xml`, the Android call notification in `android/app/src/main/res/values/strings.xml`, and iOS push notifications in `ios/App/App/en.lproj/Localizable.strings`, which the app and the notification extension both bundle (the same keys as Android; the Swift code carries the English as its fallback). The same file holds the iOS share extension's alert (`trinity_share_*`), and the iOS permission prompts are in `ios/App/App/en.lproj/InfoPlist.strings` under their `Info.plist` keys, with the `Info.plist` values as the fallback. `pnpm i18n:check` and Weblate do not cover these files, and they follow the device's language, not the one chosen in Trinity Chat. A translation of them is a `values-<language>/strings.xml` beside each Android file, without the app name, package name and URL scheme, and a `<language>.lproj/Localizable.strings` and `InfoPlist.strings`, each added to its English file's variant group, with the language in `knownRegions` in the Xcode project; Hungarian (`hu`) is the example.

Write English in `en.json` only. Translations into other languages come from the community through [Weblate](#weblate), except Hungarian, whose `hu.json` files were added in the repository at the maintainer's request and are updated either way; `en-XA` is generated and never committed.

## Convert a feature {#convert}

1. Provide the scope on each page that owns it, with `provideTranslocoScope('<scope>')` in the component's `providers`. Child components inherit it.
2. Put one `*transloco="let t; prefix: '<scope>.<area>'"` on the template's root element and replace every literal with `t('key')`. Move the English text into `en.json` unchanged. `*transloco` withholds the template until its scope has loaded. Autofocus and `viewChild` queries therefore resolve later, and the element stays absent if the file cannot load. Where a list measures its rows, load the scopes before the page renders with `resolveI18nScopes(...)` on the route, as the rooms route does.
3. Translate attributes the same way: `[attr.aria-label]="t('close')"`, `[title]`, `[placeholder]` and `[alt]`.
4. Write a sentence that contains a value as one message with named parameters: `t('accountDeleted', { accountId })`. Never build a sentence from translated pieces in code or in the template. Use ICU `plural` for counts.
5. Keep keys, not English, in TypeScript copy tables (`labelKey`, `messageKey`, a `{ key, params }` message). The component translates when it renders, so the text follows a language change. `libs/feature/auth/src/lib/auth-message.ts` shows one way to do that for error messages.
6. Data-access and util libraries return keys or typed outcomes, such as `{ kind: 'replace-refused' }`, never English. The feature maps each outcome to its message. Text the homeserver sends, such as its error message or a policy name, is shown as it is. An error whose words reach a screen keeps English in `message` for logs and carries a `messageKey`: throw a `KeyedError` from `@trinity/util/matrix`, or give a typed error that field. The feature shows it with `errorText(error, translate)`, and `runWithBusy` does so when its state has that as `formatError`. A settings validator (`ConfigValidation` in `@trinity/platform-native`) does the same: its `problem` stays English and its `messageKey` names a `settings.advanced.issue.*` message, which Settings › Advanced shows and falls back from when there is none. System notifications are the exception, because no feature renders them: the Notifications library takes a translator from `commonTranslator()` and its `notification.*` keys live in `common`, the only scope loaded on every route.
7. Add `provideI18nTesting(['common', '<scope>'])` to the component's specs. It loads the real English files and fails on a missing key, so assertions on English text stay as they are.
8. Run the app in the pseudo-language (see [below](#pseudo-language)). Any text that is not in brackets was not converted.
9. Run lint. In every template under `libs` and `apps/trinity`, it fails on plain text and on a literal `aria-label`, `aria-description`, `title`, `placeholder` or `alt`. Spec and story templates are exempt, and so is `index.html`, which paints before any script runs. It does not see a string inside a binding, such as `[title]="'Close'"`, or a literal passed to a component input, so the pseudo-language pass is still needed. Text that is the same in every language, such as the product name, takes an `eslint-disable` comment with the reason above it.

### Screens that show before the translation file {#early-screens}

The startup and recovery screens, the "open in another tab" notice, the lock screen, the title row and System status can render before `common/<language>.json` has loaded, or when it cannot load. They must not use `*transloco` or the `transloco` pipe, which show nothing until the file is there. They call `commonTranslator()` from `@trinity/runtime/i18n` instead: it never withholds text and follows the file's load and a language change. The app also bundles `common/en.json` (`commonEnglish` in `apps/trinity/src/main.ts`), so until the file arrives a `common` key reads in English, never as the key. The key finder does not see keys passed to `commonTranslator()`, so it lists them as extra keys; the [unused-key check](#check) does see them.

The shared components in `libs/components` render on those screens too, so their own labels (`components.*` in `common/en.json`, such as Close, Cancel and Loading) go through `commonTranslator()` as well. A label input that a caller can set keeps its input; only its default is translated. A spec that renders one of them needs `provideI18nTesting()`; the component libraries provide it in their test setup.

## Write messages for translators {#messages}

Messages use ICU MessageFormat:

- A parameter is `{name}`, not `{{ name }}`.
- A count uses `plural`: `{count, plural, one {# account} other {# accounts}}`. Languages have different plural forms, so put the whole phrase inside each branch.
- A single `'` is an apostrophe and stays as it is. `''` also produces `'`.
- HTML tags are plain text. Do not put markup in a message; if part of a sentence needs styling, rewrite the sentence so it doesn't.
- The app's name is "Trinity Chat"; `pnpm i18n:check` reports a message that still says only "Trinity".
- Use a separate message for each variant of a sentence rather than a message that adds a clause to another one.

## Check your work {#check}

```bash
pnpm i18n:check
```

It fails when a key used in code or a template is missing from English, when a quoted `'<scope>.…'` key in TypeScript is missing from its `en.json`, when an English message is not valid ICU, or when a community translation uses a key or parameter English does not have or is not valid ICU. It also fails on an English key that no source uses, so delete a key together with its last use.

The key finder's own list of extra keys is only a warning: it cannot see a key held in a TypeScript table or built in code. The unused-key check in `scripts/i18n-contract.mjs` decides instead. It reads every template and non-spec TypeScript file, and a key counts as used when one of these is written in quotes:

- the whole key, such as `'settings.appearance.title'` or the `common` key `'call.failed'`;
- the start of the key and the rest of it, in files of the same folder: a template's `prefix: 'rooms.sidebar'` with `t('favourites')`, or a component's table of relative keys beside its template;
- the fixed start of a key built in code, up to a dot: `` `call.ended.${reason}` `` covers every `call.ended.*` key.

When relative keys live in a different folder from the template that translates them, name the whole keys in a comment beside the table, as `libs/feature/rooms/src/lib/shared/search-affordance.ts` does. The check reads quoted text only, so a key that is still quoted in a comment or dead code counts as used.

The key finder learns a scope only from `provideTranslocoScope(...)` or a `TRANSLOCO_SCOPE` provider in the same code, and it reads literal keys in specs as used keys. When a spec needs a key that no English file defines, hold it in a variable.

At runtime a missing key or an empty message falls back to English, then to the key itself. A development build also logs it, and `provideI18nTesting` makes it throw in tests.

A language may also lack a whole scope file, or the file may fail to load. That scope then reads in English. Only `common/<language>.json` is required: the app does not switch to a language whose `common` file cannot load.

## Use the pseudo-language {#pseudo-language}

A development build (`pnpm start`) generates `en-XA` from English: every letter is accented, words are longer and each message is in brackets. Choose **[Ƥşḗḗŭŭḓǿǿ]** in the language picker on the sign-in screen or in Settings › Appearance. Text still in plain English was not converted, and text cut off or overflowing shows where a longer translation will not fit.

`e2e/browser/journeys/settings/language-switch.spec.mts` checks the sign-in page this way.

## Set up Weblate {#weblate}

This is a one-time job for the maintainer on [Hosted Weblate](https://hosted.weblate.org). Weblate reads no configuration file from the repository, so every value below is entered on the Weblate site. Field names are the ones Weblate shows.

1. Create a project. The licence of the translations is the maintainer's choice.
2. Connect the repository with **Connect GitHub account**, which installs the Hosted Weblate GitHub app. The app reads the repository, receives its change notifications, pushes translation branches and opens pull requests. Do not invite a `weblate` user as a collaborator, and give nothing permission to bypass the `main` ruleset.
3. Create the `common` component by hand with the [component settings](#weblate-component) below.
4. Install the **Component discovery** add-on on `common` with the [discovery settings](#weblate-discovery) below. Its preview must list the seven other scopes. A scope added later is found the same way.
5. Open each discovered component once. Check that it has the same translation flags, language filter and messages as `common`.

### Component settings {#weblate-component}

| Field                                 | Value                                                            |
| ------------------------------------- | ---------------------------------------------------------------- |
| Component name                        | `common`                                                         |
| Version control system                | GitHub pull request                                              |
| Source code repository                | the repository's HTTPS URL                                       |
| Repository branch                     | `main`                                                           |
| File format                           | JSON nested structure file                                       |
| File mask                             | `apps/trinity/src/assets/i18n/common/*.json`                     |
| Monolingual base language file        | `apps/trinity/src/assets/i18n/common/en.json`                    |
| Template for new translations         | empty                                                            |
| Source language                       | English                                                          |
| Language filter                       | `^(?!en-XA$)[^.]+$`                                              |
| Translation flags                     | `icu-message-format`                                             |
| File format parameters                | JSON indentation `2`                                             |
| Language code style                   | BCP style, with a hyphen (`pt-BR`)                               |
| Edit base file                        | off                                                              |
| Manage strings                        | off                                                              |
| Adding new translation                | Create new language file                                         |
| Merge style                           | Rebase                                                           |
| Push on commit                        | off                                                              |
| Commit message when translating       | `chore(i18n): update {{ language_name }} ({{ component_name }})` |
| Commit message when adding a language | `chore(i18n): add {{ language_name }} ({{ component_name }})`    |
| Commit message when removing one      | `chore(i18n): remove {{ language_name }} ({{ component_name }})` |
| Add-on commit message                 | `chore(i18n): update translation files ({{ component_name }})`   |
| Merge request message, first line     | `chore(i18n): update translations`                               |
| Translation licence                   | the maintainer's choice                                          |

English is written in the repository only, which is why **Edit base file** and **Manage strings** are off. The language filter keeps the generated `en-XA` out even if such a file is ever committed. The `icu-message-format` flag makes Weblate check `plural` and `{name}` syntax while the translator types.

### Discovery settings {#weblate-discovery}

| Field                                                           | Value                                                        |
| --------------------------------------------------------------- | ------------------------------------------------------------ |
| Regular expression to match translation files against           | `apps/trinity/src/assets/i18n/(?P<component>[^/]*)/en\.json` |
| File format                                                     | JSON nested structure file                                   |
| Customize the component name                                    | `{{ component }}`                                            |
| Define the monolingual base filename                            | `apps/trinity/src/assets/i18n/{{ component }}/en.json`       |
| Define the base file for new translations                       | empty                                                        |
| Define the file mask                                            | `apps/trinity/src/assets/i18n/{{ component }}/*.json`        |
| Language filter                                                 | `^(?!en-XA$)[^.]+$`                                          |
| Clone add-ons from the main component to the newly created ones | on                                                           |
| Remove components for inexistent files                          | on                                                           |

The expression matches the English file and has no language group. Weblate then takes the languages from the file mask, so a scope with no translation yet is still found.

### How translations arrive {#weblate-pull-requests}

Weblate commits the translators' work, pushes a branch and opens a pull request against `main`. It never pushes to `main`. The pull request needs the same checks and review as any other.

- `pnpm i18n:check` runs in CI. It fails on a key or parameter English does not have and on invalid ICU.
- Prettier skips the translated files (`.prettierignore`), so Weblate's formatting cannot fail the format check. English files are still formatted.
- `main` takes squash merges only, so the pull request title becomes the commit. It must read `chore(i18n): update translations`. Fix the title before merging if Weblate wrote another one. `chore` cuts no release and adds no release note.
- A translation pull request changes only `apps/trinity/src/assets/i18n/<scope>/<language>.json` files, never an `en.json`. Send anything else back.

Merge one in this order, because a squash gives Weblate's commits a new hash:

1. In Weblate, open **Operations › Repository maintenance**. Select **Lock**, then **Commit**, then **Push**: with "Push on commit" off, Weblate sends nothing until you push. Wait for the pull request to update.
2. Review and squash-merge the pull request.
3. In Weblate, select **Update**. If it fails, select **Reset and reapply translations**. It moves Weblate to `main` and keeps translations that were not merged yet.
4. Select **Unlock**.

## Add a language {#add-language}

A language is offered in the app only when it is in the supported list. Files that Weblate adds for other languages are shipped but not shown.

1. Wait until `apps/trinity/src/assets/i18n/common/<tag>.json` is on `main` and the language is complete enough to be useful. Other scopes may be partial: a missing file or key reads in English.
2. Add `{ tag: '<tag>', endonym: '<name>' }` to `languages` in `apps/trinity/src/environments/environment.prod.ts` and `environment.ts`. The tag must equal the file name, such as `de` or `pt-BR`. The endonym is the language's name in that language, such as `Deutsch`. It is the label in the language picker and is not translated.
3. Run the app, choose the language on the sign-in screen and in Settings › Appearance, and open a few screens.
4. Run `pnpm i18n:check`, then commit as `feat(i18n): add <language>`.

The app has no right-to-left layout yet. A right-to-left language needs that work first.
