import { Injectable } from '@angular/core';
import {
  Capacitor,
  registerPlugin,
  type PluginListenerHandle,
} from '@capacitor/core';
import { Observable } from 'rxjs';

const PLUGIN_NAME = 'ExternalLinks';

interface ExternalLinksPlugin {
  addListener(
    event: 'linkNotOpened',
    listener: () => void,
  ): Promise<PluginListenerHandle>;
}

const externalLinks = registerPlugin<ExternalLinksPlugin>(PLUGIN_NAME);

/**
 * Links that leave Trinity as plain anchors or `window.open`. Only the Android host can tell
 * that one opened nowhere, as on a device without a browser, through its local plugin.
 */
@Injectable({ providedIn: 'root' })
export class ExternalLinksService {
  /** Emits for each link no app on the device could open. */
  readonly notOpened = new Observable<void>((subscriber) => {
    if (!Capacitor.isPluginAvailable(PLUGIN_NAME)) return undefined;
    const handle = externalLinks.addListener('linkNotOpened', () =>
      subscriber.next(),
    );
    handle.catch(() => undefined);
    return () =>
      void handle.then((value) => value.remove()).catch(() => undefined);
  });
}
