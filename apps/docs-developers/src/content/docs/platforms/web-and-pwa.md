---
title: Web and PWA
description: Build, serve, and validate Trinity's browser and installable PWA delivery.
audience: developer
contentChannel: develop
canonicalTopic: platform-web-pwa
pageType: how-to
platforms: [web]
---

The web host runs the shared Angular renderer directly. Its production build is also the renderer copied into every packaged host.

## Develop in a browser {#develop-browser}

```bash
pnpm start
```

Open the printed address, normally `http://localhost:4200`. Development serving does not enable the production service worker and does not prove the built PWA fallback.

## Build the delivery artifact {#build-web}

```bash
pnpm build
pnpm nx run trinity-e2e-web:production-pwa
```

The `trinity` production target writes a flat bundle to root `www/`; `index.html` sits directly in that directory. The production-PWA journey checks the built host, navigation fallback, assets, and service worker without Docker.

Releases ship this bundle as `Trinity-Chat-Web-<version>.zip` and as the `ghcr.io/quwisky/trinity-chat-web` image built from it; see [Self-host a release](#self-host-release).

## Keep browser boundaries explicit {#browser-boundaries}

Use Web Host adapters for browser implementations and expected unavailable operations. Origin storage is script-readable and must not be described as an OS-secure credential store. Browser responsive emulation proves web behavior only; it does not exercise Capacitor plugins, installed WebViews, or native lifecycle.

Run focused unit and browser journeys for product behavior, then add build, typecheck, lint, stylelint, and architecture checks as the change requires. Read [component and browser tests](../../testing/component-and-browser-tests/) for evidence selection.

## Receiving shares {#share-target}

`manifest.webmanifest` declares a `share_target` with `GET` and the `title`, `text` and `url` parameters, so an installed PWA is listed in the system share sheet for text and links. [Only Chromium-based browsers implement it](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest/Reference/share_target#browser_compatibility); Safari and Firefox ignore the member. Files would need `POST` and a service worker handler and are not declared.

The browser opens `/share?title=…&text=…&url=…`. `captureWebShare` (`libs/platform-native`) runs in `main.ts` before the router: it joins the parts into one text without repeating a link or title the text already holds, drops control characters, bounds it to 10 000 characters, keeps it in session storage and replaces the address with `/`. Session storage carries it through the sign-in redirect and an SSO round trip. `ShareTargetService.received` takes it out of session storage and hands it over once to the same `ShareIntoRoomService` flow the [Android share](../android/#share-target) uses, when the rooms page is shown and App lock is open; a reload after that, while the room picker is still open, drops the share. The parameters are read on `/share` only, and anyone can link to that address: the text reaches a draft only after the person picks a conversation, and is never sent for them. The service worker answers `/share` with `index.html` because Angular matches navigation URLs without the query string, so a shared link's dots do not matter; before it controls the page the web server must, which is why `container/sws.toml` rewrites `/share`. `web-share-target.spec.mts` covers the launch address; the system share sheet itself is untested.

## Self-host a release {#self-host-release}

Every Trinity release ships the web app in two forms. Both contain the same files.

### Container image {#self-host-container}

```sh
docker run -d -p 8080:8080 ghcr.io/quwisky/trinity-chat-web:next
```

Use `:next` until the first stable release named Trinity Chat is published; from then on `latest` follows stable releases. The image used to be called `ghcr.io/quwisky/trinity-web`. That name still gets every new release, and only it has the older ones.

Open `http://localhost:8080`. The image runs as a non-root user, listens on port 8080 and
answers `/health` for health checks. It supports `linux/amd64` and `linux/arm64`.

| Tag      | Follows                           |
| -------- | --------------------------------- |
| `latest` | the newest stable release         |
| `X.Y`    | the newest stable `X.Y.*` release |
| `X.Y.Z`  | exactly that release              |
| `next`   | the newest prerelease             |

Pin `X.Y.Z` in production and update deliberately.

The image serves the bundled Element Call under `/element-call/` with `Content-Security-Policy: frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN` (`container/sws.toml`).

### Release zip {#self-host-zip}

Download `Trinity-Chat-Web-X.Y.Z.zip` from the
[releases page](https://github.com/quwisky/trinity-matrix-client/releases) and serve
`trinity-web/www/` from any static web server. The server must:

- answer unknown app routes (`/login`, `/rooms/…`, `/settings/…`, `/encryption/…`, `/share`)
  with `index.html`, but return 404 for missing files with an extension;
- send `Cache-Control: no-cache` for `index.html`, `ngsw.json`, `ngsw-worker.js`,
  `push-worker.js` and `manifest.webmanifest`, and may cache hashed `*.js`/`*.css` files for a year,
  but never a 404;
- serve `.wasm` as `application/wasm`;
- send `Content-Security-Policy: frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN`
  for `/element-call/`, so other sites can't frame the call page. The page carries its own script
  policy in a `<meta>` tag.

The container's [`sws.toml`](https://github.com/quwisky/trinity-matrix-client/blob/main/container/sws.toml)
is a complete reference configuration.

### HTTPS {#self-host-https}

Serve Trinity over HTTPS (or `localhost`). Browsers only install the app and run its service
worker on secure origins, and Trinity needs one to run at all: it uses the Web Locks API to run
in one tab at a time, so over plain HTTP on another address it shows "Trinity needs a secure
connection" and does not start.

HTTPS also matters for sign-in. Over HTTPS, Trinity registers with the homeserver's sign-in
provider (Matrix Authentication Service, or Tuwunel's built-in one) under the address you serve
it from. Both refuse the plain HTTP address of a `localhost` copy by default.

Third-party notices are in `3rdpartylicenses.txt` and
`assets/licences/`, which Settings shows under About; see
[Third-party licences](../../reference/third-party-licences/).
