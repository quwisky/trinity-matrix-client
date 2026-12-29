import type { Routes } from '@angular/router';

/** The only import of the admin pages, which keeps them in a chunk of their own. */
export const loadServerAdminRoutes = (): Promise<Routes> =>
  import('./server-admin.routes').then((module) => module.serverAdminRoutes);
