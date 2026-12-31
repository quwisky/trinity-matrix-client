import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, type Routes } from '@angular/router';
import { encodeRoomSegment } from '@trinity/util/matrix';
import { describe, expect, it } from 'vitest';
import { serverAdminRoutes } from './server-admin.routes';

@Component({ template: '' })
class BlankComponent {}

/** The real addresses, with a blank page behind each. */
const blank = (routes: Routes = []): Routes =>
  routes.map((route) => ({
    ...route,
    ...(route.component && { component: BlankComponent }),
    ...(route.children && { children: blank(route.children) }),
  }));
const ROOM = encodeRoomSegment('!a.b:one.example');
const USER = encodeRoomSegment('@crypto.deals:one.example');

describe('serverAdminRoutes', () => {
  it.each([
    ['/reports/message/12', '/reports/message/12'],
    ['/reports/person/3', '/reports/person/3'],
    ['/reports/room/3', '/elsewhere'],
    [`/users/${USER}?account=me`, `/users/${USER}?account=me`],
    ['/users/@deals:one.example?account=me', '/users?account=me'],
    [`/users/${encodeRoomSegment('!room:one.example')}`, '/users'],
    [`/users/${USER}/rooms`, `/users/${USER}/rooms`],
    [`/users/${USER}/devices`, '/elsewhere'],
    ['/users/@deals:one.example', '/users'],
    [`/rooms/${ROOM}?account=me`, `/rooms/${ROOM}?account=me`],
    [`/rooms/${ROOM}/members`, `/rooms/${ROOM}/members`],
    [`/rooms/${ROOM}/admins`, `/rooms/${ROOM}/admins`],
    [`/rooms/${ROOM}/admins/add`, `/rooms/${ROOM}/admins/add`],
    [`/rooms/${ROOM}/admins/x`, '/elsewhere'],
    [`/rooms/${ROOM}/details`, `/rooms/${ROOM}/details`],
    [`/rooms/${ROOM}/notreal`, '/elsewhere'],
    ['/rooms/!a.b:one.example?account=me', '/rooms?account=me'],
    [`/rooms/${USER}`, '/rooms'],
    [`/rooms/${encodeRoomSegment('#alias:one.example')}`, '/rooms'],
    ['/codes?account=me', '/codes?account=me'],
    ['/codes/x', '/elsewhere'],
  ])('leads %s to %s', async (address, destination) => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          ...blank(serverAdminRoutes[0].children),
          { path: 'elsewhere', component: BlankComponent },
          { path: '**', redirectTo: 'elsewhere' },
        ]),
      ],
    });
    const router = TestBed.inject(Router);

    await router.navigateByUrl(address);

    expect(router.url).toBe(destination);
  });
});
