import { Location } from '@angular/common';
import { provideLocationMocks } from '@angular/common/testing';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { SessionStorageService } from '@trinity/platform-native';
import { MockProvider } from 'ng-mocks';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { pushAccountGuard } from './push-account.guard';

describe('pushAccountGuard', () => {
  @Component({ template: '' })
  class RoomsPage {}

  it.each([
    [
      'opens the room in the account the tag names',
      '/rooms/IXI6aHM?push=my-sign-in',
      '/rooms/IXI6aHM?account=@me:hs',
    ],
    [
      'opens only the app for a tag no account has',
      '/rooms/IXI6aHM?push=gone&account=@me:hs',
      '/rooms',
    ],
    ['opens only the app for an empty tag', '/rooms/IXI6aHM?push=', '/rooms'],
    [
      'leaves any other address alone',
      '/rooms/IXI6aHM?account=@me:hs',
      '/rooms/IXI6aHM?account=@me:hs',
    ],
  ])('%s', async (_name, url, opened) => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          {
            path: 'rooms',
            canActivate: [pushAccountGuard],
            component: RoomsPage,
          },
          {
            path: 'rooms/:roomId',
            canActivate: [pushAccountGuard],
            component: RoomsPage,
          },
        ]),
        provideLocationMocks(),
        MockProvider(SessionStorageService, {
          accountTagged: (tag) => of(tag === 'my-sign-in' ? '@me:hs' : null),
        }),
      ],
    });

    await TestBed.inject(Router).navigateByUrl(url);

    expect(TestBed.inject(Location).path()).toBe(opened);
  });
});
