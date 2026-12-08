import '../../../../test-setup.base';
import { TestBed } from '@angular/core/testing';
import { provideLocaleStub } from '@trinity/runtime/i18n-testing';
import { beforeEach } from 'vitest';

beforeEach(() => {
  TestBed.configureTestingModule({ providers: [provideLocaleStub()] });
});
