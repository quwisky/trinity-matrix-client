export const environment = {
  production: true,
  languages: [
    { tag: 'en', endonym: 'English' },
    { tag: 'hu', endonym: 'Magyar' },
  ],
  // See environment.ts.
  push: {
    gatewayUrl: 'https://push.trinityproject.dev/_matrix/push/v1/notify',
  } as { gatewayUrl: string; appId?: string; vapidPublicKey?: string } | null,
  // See environment.ts.
  issueTracker: {
    repositoryUrl: 'https://github.com/quwisky/trinity-matrix-client',
  } as { repositoryUrl: string } | null,
};
