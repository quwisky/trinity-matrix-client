import { app } from 'electron';
import type { Certificate } from 'electron';
import { t } from './i18n';
import { showMessage } from './message-box';

/** Per server, for this run: its connections open in parallel and must not each ask. */
const choices = new Map<string, Promise<Certificate | undefined>>();

async function choose(
  server: string,
  certificates: readonly Certificate[],
): Promise<Certificate | undefined> {
  const decline = certificates.length;
  const { response } = await showMessage({
    type: 'question',
    message: t('certificate.asked', { server }),
    detail: t('certificate.askedDetail'),
    buttons: [
      ...certificates.map(
        ({ subjectName, issuerName }) => `${subjectName} (${issuerName})`,
      ),
      t('certificate.decline'),
    ],
    defaultId: decline,
    cancelId: decline,
  });
  return certificates[response];
}

/**
 * Ask before identifying the person to a server with a certificate from their store.
 * Electron otherwise sends the first one that fits. `server` is `host:port`.
 */
export function registerClientCertificatePrompt(): void {
  app.on(
    'select-client-certificate',
    (event, _contents, server, certificates, callback) => {
      event.preventDefault();
      const choice =
        choices.get(server) ??
        choose(server, certificates).catch(() => undefined);
      choices.set(server, choice);
      void choice.then((certificate) =>
        certificate ? callback(certificate) : callback(),
      );
    },
  );
}
