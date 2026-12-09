export const environment = {
  production: true,
  languages: [{ tag: 'en', endonym: 'English' }],
  // See environment.ts.
  push: {
    gatewayUrl: 'https://push.trinityproject.dev/_matrix/push/v1/notify',
  } as { gatewayUrl: string; appId?: string } | null,
  // See environment.ts.
  issueTracker: {
    repositoryUrl: 'https://github.com/quwisky/trinity-matrix-client',
  } as { repositoryUrl: string } | null,
};
