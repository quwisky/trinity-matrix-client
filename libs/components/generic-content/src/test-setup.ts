import '../../../../test-setup.base';
import { TestBed } from '@angular/core/testing';
import { provideTrnIcons } from '@trinity/components/foundations';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { beforeEach } from 'vitest';

beforeEach(() => {
  TestBed.configureTestingModule({
    providers: [provideTrnIcons(), provideI18nTesting()],
  });
});
