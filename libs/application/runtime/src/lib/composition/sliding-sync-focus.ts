import {
  effect,
  inject,
  makeEnvironmentProviders,
  provideEnvironmentInitializer,
  type EnvironmentProviders,
} from '@angular/core';
import { WorkspaceNavigationService } from '@trinity/application/workspace';
import { MatrixClientService } from '@trinity/data-access/matrix-client';

/** Keeps the open room subscribed in full on a sliding sync account. */
export function provideSlidingSyncFocus(): EnvironmentProviders {
  return makeEnvironmentProviders([
    provideEnvironmentInitializer(() => {
      const navigation = inject(WorkspaceNavigationService);
      const matrix = inject(MatrixClientService);
      effect(() => matrix.focusRoom(navigation.activeRoomId()));
    }),
  ]);
}
