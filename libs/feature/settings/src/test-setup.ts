import '../../../../test-setup.base';
import { TestBed } from '@angular/core/testing';
import { provideTrnIcons } from '@trinity/components/foundations';
import { provideLocaleStub } from '@trinity/runtime/i18n-testing';
import { beforeEach } from 'vitest';

beforeEach(() => {
  TestBed.configureTestingModule({
    providers: [provideTrnIcons(), provideLocaleStub()],
  });
});
