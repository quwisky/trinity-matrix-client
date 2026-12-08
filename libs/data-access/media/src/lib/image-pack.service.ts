import {
  effect,
  Injectable,
  type Signal,
  type WritableSignal,
  inject,
  signal,
  untracked,
} from '@angular/core';
import {
  ClientEvent,
  RoomEvent,
  type MatrixClient,
  type MatrixEvent,
  RoomStateEvent,
} from 'matrix-js-sdk';
import {
  MatrixClientService,
  projectFromClient,
} from '@trinity/data-access/matrix-client';
import { ImagePackSelectionStore } from './image-pack-selection.store';
import { readImagePacks } from './image-pack-read';
import {
  IMAGE_PACK_EVENT_TYPE,
  IMAGE_PACK_ROOMS_EVENT_TYPE,
  LEGACY_IMAGE_PACK_EVENT_TYPE,
  LEGACY_IMAGE_PACK_ROOMS_EVENT_TYPE,
  LEGACY_PERSONAL_IMAGE_PACK_EVENT_TYPE,
  PERSONAL_IMAGE_PACK_EVENT_TYPE,
  type ImagePack,
} from './image-pack.model';

export * from './image-pack.model';
export * from './image-pack-read';

interface WatchedRoom {
  readonly packs: WritableSignal<readonly ImagePack[]>;
  consumers: number;
}

/** Projects the MSC2545 packs available to a room from account data and room state. */
@Injectable({ providedIn: 'root' })
export class ImagePackService {
  private readonly matrix = inject(MatrixClientService);
  private readonly selections = inject(ImagePackSelectionStore);
  private readonly watched = new Map<string, WatchedRoom>();

  private readonly onStateEvent = (event: MatrixEvent): void => {
    if (
      event.getType() === IMAGE_PACK_EVENT_TYPE ||
      event.getType() === LEGACY_IMAGE_PACK_EVENT_TYPE
    ) {
      this.projection.schedule();
    }
  };

  private readonly onAccountData = (event: MatrixEvent): void => {
    if (event.getType() === IMAGE_PACK_ROOMS_EVENT_TYPE) {
      const client = this.projection.client();
      if (client) {
        this.selections.clear(client);
      }
      this.projection.schedule();
    } else if (
      event.getType() === LEGACY_IMAGE_PACK_ROOMS_EVENT_TYPE ||
      event.getType() === PERSONAL_IMAGE_PACK_EVENT_TYPE ||
      event.getType() === LEGACY_PERSONAL_IMAGE_PACK_EVENT_TYPE
    ) {
      this.projection.schedule();
    }
  };

  private readonly projection = projectFromClient({
    id: 'media.image-packs',
    matrix: this.matrix,
    bind: (client) => {
      client.on?.(RoomStateEvent.Events, this.onStateEvent);
      client.on?.(RoomEvent.MyMembership, this.projection.schedule);
      client.on?.(ClientEvent.AccountData, this.onAccountData);
    },
    unbind: (client) => {
      client.off?.(RoomStateEvent.Events, this.onStateEvent);
      client.off?.(RoomEvent.MyMembership, this.projection.schedule);
      client.off?.(ClientEvent.AccountData, this.onAccountData);
    },
    rebuild: (client) => {
      for (const [roomId, watched] of this.watched) {
        watched.packs.set(
          readImagePacks(client, roomId, this.selections.get(client)),
        );
      }
    },
    reset: () => {
      for (const watched of this.watched.values()) {
        watched.packs.set([]);
      }
    },
  });

  constructor() {
    effect(() => {
      const client = this.projection.client();
      if (client) this.selections.get(client);
      if (this.projection.isConnected()) this.projection.schedule();
    });
  }

  packsFor(roomId: string): Signal<readonly ImagePack[]> {
    return this.watchedRoom(roomId).packs.asReadonly();
  }

  /**
   * Hold `roomId`'s projection. Callable from an effect: it reads the client and the
   * account selection untracked, so a selection change cannot re-run the caller's
   * effect. That re-run would disconnect and recreate the room's entry, stranding a
   * consumer still reading the old entry's signal.
   */
  connect(roomId: string): void {
    untracked(() => {
      this.watchedRoom(roomId).consumers += 1;
      this.projection.connect();
    });
  }

  disconnect(roomId: string): void {
    untracked(() => {
      const watched = this.watched.get(roomId);
      if (!watched) return;
      watched.consumers = Math.max(0, watched.consumers - 1);
      if (watched.consumers > 0) return;
      watched.packs.set([]);
      this.watched.delete(roomId);
      if (this.watched.size === 0) this.projection.disconnect();
    });
  }

  private watchedRoom(roomId: string): WatchedRoom {
    let watched = this.watched.get(roomId);
    if (!watched) {
      watched = {
        packs: signal(this.readPacks(roomId), {
          equal: samePacks,
        }),
        consumers: 0,
      };
      this.watched.set(roomId, watched);
    }
    return watched;
  }

  private readClient(): MatrixClient | null {
    return (
      this.projection.client() ??
      (this.matrix.isInitialized ? this.matrix.instance : null)
    );
  }

  private readPacks(roomId: string): readonly ImagePack[] {
    const client = this.readClient();
    return readImagePacks(
      client,
      roomId,
      client ? this.selections.get(client) : null,
    );
  }
}

function samePacks(a: readonly ImagePack[], b: readonly ImagePack[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
