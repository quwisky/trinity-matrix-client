import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { encodeRoomSegment } from '@trinity/util/matrix';
import { describe, expect, it } from 'vitest';
import { serverAdminRoutes } from './server-admin.routes';

@Component({ template: '' })
class BlankComponent {}

/** The real addresses, with a blank page behind each. */
const blankChildren = (serverAdminRoutes[0].children ?? []).map((route) =>
  route.component ? { ...route, component: BlankComponent } : route,
);
const USER = encodeRoomSegment('@crypto.deals:one.example');

describe('serverAdminRoutes', () => {
  it.each([
    ['/reports/message/12', '/reports/message/12'],
    ['/reports/person/3', '/reports/person/3'],
    ['/reports/room/3', '/elsewhere'],
    [`/users/${USER}?account=me`, `/users/${USER}?account=me`],
    ['/users/@deals:one.example?account=me', '/users?account=me'],
    [`/users/${encodeRoomSegment('!room:one.example')}`, '/users'],
    [`/users/${USER}/devices`, '/elsewhere'],
  ])('leads %s to %s', async (address, destination) => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          ...blankChildren,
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
