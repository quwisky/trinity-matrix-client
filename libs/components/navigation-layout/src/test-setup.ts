import '../../../../test-setup.base';
import { TestBed } from '@angular/core/testing';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { beforeEach } from 'vitest';

beforeEach(() => {
  TestBed.configureTestingModule({ providers: [provideI18nTesting()] });
});
