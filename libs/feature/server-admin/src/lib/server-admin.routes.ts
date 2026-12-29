import type { Routes } from '@angular/router';
import { ReportsListComponent } from './reports/reports-list.component';
import { ServerAdminPage } from './server-admin.page';

/** Every page is imported statically, so the area stays one chunk. */
export const serverAdminRoutes: Routes = [
  {
    path: '',
    component: ServerAdminPage,
    children: [{ path: 'reports', component: ReportsListComponent }],
  },
];
