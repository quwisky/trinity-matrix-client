---
title: Translations
description: Move a feature's text into translation files, write messages translators can work with, and check the result.
audience: developer
contentChannel: develop
canonicalTopic: contributing-translations
pageType: how-to
platforms: [web, desktop, android, ios]
---

Trinity shows text through [Transloco](https://jsverse.gitbook.io/transloco). English is the source language. Features are converted one at a time; the sign-in, registration and password reset screens (`libs/feature/auth`) are the worked example for the steps below.

## Where the files live {#files}

Each scope has a folder under `apps/trinity/src/assets/i18n/<scope>/` with one `<language>.json` per language. `common` holds text used across the app. Every other folder is a feature scope, such as `settings` or `auth`, loaded when that feature first renders. A scope name is one word or camelCase, such as `roomSettings`, because it is also the first part of each key. Add a new scope to `I18N_SCOPES` in `@trinity/runtime/i18n` as well.

The service worker prefetches every `en.json`, so English works offline. Other languages are fetched the first time they are used.

Write English in `en.json` only. Translations into other languages come from the community; `en-XA` is generated and never committed.

## Convert a feature {#convert}

1. Provide the scope on each page that owns it, with `provideTranslocoScope('<scope>')` in the component's `providers`. Child components inherit it.
2. Put one `*transloco="let t; prefix: '<scope>.<area>'"` on the template's root element and replace every literal with `t('key')`. Move the English text into `en.json` unchanged. `*transloco` withholds the template until its scope has loaded. Autofocus and `viewChild` queries therefore resolve later, and the element stays absent if the file cannot load. Where a list measures its rows, load the scopes before the page renders with `resolveI18nScopes(...)` on the route, as the rooms route does.
3. Translate attributes the same way: `[attr.aria-label]="t('close')"`, `[title]`, `[placeholder]` and `[alt]`.
4. Write a sentence that contains a value as one message with named parameters: `t('accountDeleted', { accountId })`. Never build a sentence from translated pieces in code or in the template. Use ICU `plural` for counts.
5. Keep keys, not English, in TypeScript copy tables (`labelKey`, `messageKey`, a `{ key, params }` message). The component translates when it renders, so the text follows a language change. `libs/feature/auth/src/lib/auth-message.ts` shows one way to do that for error messages.
6. Data-access and util libraries return keys or typed outcomes, such as `{ kind: 'replace-refused' }`, never English. The feature maps each outcome to its message. Text the homeserver sends, such as its error message or a policy name, is shown as it is.
7. Add `provideI18nTesting(['common', '<scope>'])` to the component's specs. It loads the real English files and fails on a missing key, so assertions on English text stay as they are.
8. Run the app in the pseudo-language (see [below](#pseudo-language)). Any text that is not in brackets was not converted.
9. Add the converted folder to the translation block in `eslint.config.mjs`. From then on lint fails on plain text in its templates and on a literal `aria-label`, `aria-description`, `title`, `placeholder` or `alt`. It does not see a string inside a binding, such as `[title]="'Close'"`, or a literal passed to a component input, so the pseudo-language pass is still needed. Text that is the same in every language, such as the product name, takes an `eslint-disable` comment with the reason above it.

### Screens that show before the translation file {#early-screens}

The startup and recovery screens, the "open in another tab" notice, the lock screen, the title row and System status can render before `common/<language>.json` has loaded, or when it cannot load. They must not use `*transloco` or the `transloco` pipe, which show nothing until the file is there. They call `commonTranslator()` from `@trinity/runtime/i18n` instead: it never withholds text and follows the file's load and a language change. The app also bundles `common/en.json` (`commonEnglish` in `apps/trinity/src/main.ts`), so until the file arrives a `common` key reads in English, never as the key. The key finder does not see keys passed to `commonTranslator()`, so they show up as extra keys.

The shared components in `libs/components` render on those screens too, so their own labels (`components.*` in `common/en.json`, such as Close, Cancel and Loading) go through `commonTranslator()` as well. A label input that a caller can set keeps its input; only its default is translated. A spec that renders one of them needs `provideI18nTesting()`; the component libraries provide it in their test setup.

## Write messages for translators {#messages}

Messages use ICU MessageFormat:

- A parameter is `{name}`, not `{{ name }}`.
- A count uses `plural`: `{count, plural, one {# account} other {# accounts}}`. Languages have different plural forms, so put the whole phrase inside each branch.
- A single `'` is an apostrophe and stays as it is. `''` also produces `'`.
- HTML tags are plain text. Do not put markup in a message; if part of a sentence needs styling, rewrite the sentence so it doesn't.
- Use a separate message for each variant of a sentence rather than a message that adds a clause to another one.

## Check your work {#check}

```bash
pnpm i18n:check
```

It fails when a key used in code or a template is missing from English, when a quoted `'<scope>.…'` key in TypeScript is missing from its `en.json`, when an English message is not valid ICU, or when a community translation uses a key or parameter English does not have or is not valid ICU. Keys it lists as extra are only a warning; a key used only through a variable shows up there.

The key finder learns a scope only from `provideTranslocoScope(...)` or a `TRANSLOCO_SCOPE` provider in the same code, and it reads literal keys in specs as used keys. When a spec needs a key that no English file defines, hold it in a variable.

At runtime a missing key falls back to English, then to the key itself. A development build also logs it, and `provideI18nTesting` makes it throw in tests.

## Use the pseudo-language {#pseudo-language}

A development build (`pnpm start`) generates `en-XA` from English: every letter is accented, words are longer and each message is in brackets. Choose **[Ƥşḗḗŭŭḓǿǿ]** in the language picker on the sign-in screen or in Settings › Appearance. Text still in plain English was not converted, and text cut off or overflowing shows where a longer translation will not fit.

`e2e/browser/journeys/settings/language-switch.spec.mts` checks the sign-in page this way.
