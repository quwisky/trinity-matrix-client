import { computed, inject, type Signal } from '@angular/core';
import {
  ServerAdminOfferService,
  type ServerAdminOffer,
} from '@trinity/data-access/server-admin';
import { ServerAdminNavigation } from '../server-admin-navigation';

/** What the acting account can manage; null without one. Call it in an injection context. */
export function actingOffer(): Signal<ServerAdminOffer | null> {
  const nav = inject(ServerAdminNavigation);
  const offers = inject(ServerAdminOfferService);
  return computed(() => {
    const accountId = nav.accountId();
    return accountId === null ? null : offers.offerOf(accountId);
  });
}
