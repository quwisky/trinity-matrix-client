import type { Routes, UrlSegment } from '@angular/router';
import { ReportPage } from './reports/report.page';
import { ReportsListComponent } from './reports/reports-list.component';
import { ServerAdminPage } from './server-admin.page';
import { UsersListComponent } from './users/users-list.component';

/** Every page is imported statically, so the area stays one chunk. */
export const serverAdminRoutes: Routes = [
  {
    path: '',
    component: ServerAdminPage,
    children: [
      { path: 'reports', component: ReportsListComponent },
      {
        path: 'reports/:kind/:id',
        component: ReportPage,
        canMatch: [
          (_route: unknown, [, kind]: UrlSegment[]) =>
            kind.path === 'message' || kind.path === 'person',
        ],
      },
      { path: 'users', component: UsersListComponent },
    ],
  },
];
