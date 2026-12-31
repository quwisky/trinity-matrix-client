import type { Routes, UrlSegment } from '@angular/router';
import { decodeRoomSegment, decodeUserSegment } from '@trinity/util/matrix';
import { SignUpCodesComponent } from './codes/sign-up-codes.component';
import { ReportPage } from './reports/report.page';
import { ReportsListComponent } from './reports/reports-list.component';
import { ChooseAdminPage } from './rooms/choose-admin.page';
import { RoomAdminsPage } from './rooms/room-admins.page';
import { RoomDetailsPage } from './rooms/room-details.page';
import { RoomMembersPage } from './rooms/room-members.page';
import { RoomPage } from './rooms/room.page';
import { RoomsListComponent } from './rooms/rooms-list.component';
import { PARENT_SEGMENTS } from './server-admin-navigation';
import { ServerAdminPage } from './server-admin.page';
import { UserRoomsPage } from './users/user-rooms.page';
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
        canMatch: [
          (_route: unknown, [, user]: UrlSegment[]) =>
            decodeUserSegment(user.path) !== null,
        ],
        children: [
          { path: '', component: UserPage },
          {
            path: 'rooms',
            component: UserRoomsPage,
            data: { [PARENT_SEGMENTS]: 2 },
          },
        ],
      },
      // An address that names no user.
      { path: 'users/:user', pathMatch: 'full', redirectTo: 'users' },
      { path: 'rooms', component: RoomsListComponent },
      {
        path: 'rooms/:room',
        canMatch: [
          // An address of a room is not its ID, which the server asks for.
          (_route: unknown, [, room]: UrlSegment[]) =>
            decodeRoomSegment(room.path)?.startsWith('!') ?? false,
        ],
        children: [
          { path: '', component: RoomPage },
          {
            path: 'members',
            component: RoomMembersPage,
            data: { [PARENT_SEGMENTS]: 2 },
          },
          {
            path: 'admins',
            component: RoomAdminsPage,
            data: { [PARENT_SEGMENTS]: 2 },
          },
          {
            path: 'admins/add',
            component: ChooseAdminPage,
            data: { [PARENT_SEGMENTS]: 3 },
          },
          {
            path: 'details',
            component: RoomDetailsPage,
            data: { [PARENT_SEGMENTS]: 2 },
          },
        ],
      },
      // An address that names no room.
      { path: 'rooms/:room', pathMatch: 'full', redirectTo: 'rooms' },
      // A code opens in a dialog, so that it is never in an address.
      { path: 'codes', component: SignUpCodesComponent },
    ],
  },
];
