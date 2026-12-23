// This file can be replaced during build by using the `fileReplacements` array.
// The production build replaces `environment.ts` with `environment.prod.ts`.
// The list of file replacements can be found in `apps/trinity/project.json`.

export const environment = {
  production: false,
  // `en-XA` is the generated pseudo-locale; only builds that copy its files may list it.
  languages: [
    { tag: 'en', endonym: 'English' },
    { tag: 'hu', endonym: 'Magyar' },
    { tag: 'en-XA', endonym: '[Ƥşḗḗŭŭḓǿǿ]' },
  ],
  // Native push through the Trinity push gateway
  // (https://github.com/quwisky/trinity-push-gateway). `appId` is the base pusher app id
  // (`.ios`/`.android` is appended) and is optional: it defaults to the bundle id
  // (DEFAULT_APP_ID). A fork can set `push` to null to build without native push.
  // `vapidPublicKey` (the gateway's, base64url) switches on Web Push for the installed web
  // app; leave it out until the gateway sends Web Push. Matches PushConfig.
  push: {
    gatewayUrl: 'https://push.trinityproject.dev/_matrix/push/v1/notify',
  } as { gatewayUrl: string; appId?: string; vapidPublicKey?: string } | null,
  // The GitHub repository in which Report a bug opens a pre-filled issue, from Settings ›
  // Advanced, the sign-in screen, System status and the desktop title bar. A fork sets its
  // own repository, or null to hide Report a bug everywhere.
  issueTracker: {
    repositoryUrl: 'https://github.com/quwisky/trinity-matrix-client',
  } as { repositoryUrl: string } | null,
};
