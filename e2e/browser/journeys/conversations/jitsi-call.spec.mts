import { expect, test, testResourceId } from '../../../fixtures.mts';
import {
  homeserverSession,
  login,
  type HomeserverSession,
} from '../../../support/app.mts';
import { registerUser } from '../../../support/account.mts';
import { openNamedRoom as openRoom } from '../../../support/message-composer.mts';

const session = homeserverSession();

test.describe('Jitsi call', () => {
  test.skip(!session.available, 'needs a homeserver');

  test('a room with a Jitsi widget offers its call, opened in the browser', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}jc`;
    const user = `jitsi-user-${runId}`;
    const pass = `${user}-pass`;
    const roomName = `Jitsi ${runId}`;
    const conferenceId = 'JitsiAbcdefghijklmnopqrstuvwx';
    // Records the hand-off instead of opening a tab, so no Jitsi server is contacted.
    await page.addInitScript(() => {
      const opened: string[] = [];
      Object.assign(window, { openedExternally: opened });
      window.open = (url) => {
        opened.push(String(url));
        return null;
      };
    });

    await registerUser(request, user, pass);
    const { access_token } = await request
      .post(`${hs}/_matrix/client/v3/login`, {
        data: {
          type: 'm.login.password',
          identifier: { type: 'm.id.user', user },
          password: pass,
        },
      })
      .then((response) => response.json());
    await request.post(`${hs}/_matrix/client/v3/createRoom`, {
      headers: { Authorization: `Bearer ${access_token}` },
      data: {
        name: roomName,
        preset: 'private_chat',
        initial_state: [
          {
            type: 'im.vector.modular.widgets',
            state_key: 'jitsi-call',
            content: {
              name: 'Jitsi',
              type: 'jitsi',
              url: `https://widgets.example/jitsi.html?confId=${conferenceId}`,
              data: {
                domain: 'meet.example.org',
                conferenceId,
                isAudioOnly: false,
              },
            },
          },
        ],
      },
    });

    await login(page, { available: true, hs, user, pass } as HomeserverSession);
    await openRoom(page, roomName);
    await page.getByTestId('start-call').click();

    await expect(page.getByTestId('jitsi-call-host')).toContainText(
      'meet.example.org',
    );
    await page.getByTestId('join-jitsi-call').click();

    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { openedExternally: string[] })
              .openedExternally,
        ),
      )
      .toEqual([`https://meet.example.org/${conferenceId}`]);
  });
});
