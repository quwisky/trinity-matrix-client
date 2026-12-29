import type { Routes, UrlSegment } from '@angular/router';
import { decodeUserSegment } from '@trinity/util/matrix';
import { ReportPage } from './reports/report.page';
import { ReportsListComponent } from './reports/reports-list.component';
import { ServerAdminPage } from './server-admin.page';
import { UserPage } from './users/user.page';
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
      {
        path: 'users/:user',
        component: UserPage,
        canMatch: [
          (_route: unknown, [, user]: UrlSegment[]) =>
            decodeUserSegment(user.path) !== null,
        ],
      },
      // An address that names no user.
      { path: 'users/:user', pathMatch: 'full', redirectTo: 'users' },
    ],
  },
];
