import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  hiddenSettingsParts,
  matchingSettingsSections,
} from './settings-sections';

describe('matchingSettingsSections', () => {
  const text = (key: string) => TestBed.inject(TranslocoService).translate(key);

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideI18nTesting(['common', 'settings'])],
    });
  });

  it('returns one section result per section for an empty query', () => {
    const results = matchingSettingsSections('  ', text);
    expect(results).toHaveLength(14);
    expect(results.every((result) => result.part === undefined)).toBe(true);
  });

  it('matches section labels and groups as before', () => {
    expect(
      matchingSettingsSections('preferences', text).map(
        ({ section }) => section.path,
      ),
    ).toEqual(['appearance', 'notifications', 'privacy']);
  });

  it('matches a part by its title', () => {
    const results = matchingSettingsSections('code', text);
    expect(results).toHaveLength(1);
    expect(results[0].section.path).toBe('appearance');
    expect(results[0].part).toMatchObject({
      id: 'code-blocks',
      labelKey: 'settings.appearance.codeBlocks.title',
    });
  });

  it('matches a part of a section that does not match itself', () => {
    const results = matchingSettingsSections('keyword', text);
    expect(
      results.map(({ section, part }) => [section.path, part?.id]),
    ).toEqual([['notifications', 'keywords']]);
  });

  it('finds presence as a part of Profile', () => {
    const results = matchingSettingsSections('presence', text);
    expect(
      results.map(({ section, part }) => [section.path, part?.id]),
    ).toEqual([['profile', 'presence']]);
  });

  it.each(['key backup', 'verification'])(
    'finds the security group that holds %s',
    (query) => {
      const results = matchingSettingsSections(query, text);
      expect(
        results.map(({ section, part }) => [section.path, part?.id]),
      ).toEqual([['security', 'this-session']]);
    },
  );

  it('finds the devices to check as a part of Devices', () => {
    const results = matchingSettingsSections('check these', text);
    expect(
      results.map(({ section, part }) => [section.path, part?.id]),
    ).toEqual([['devices', 'check-devices']]);
  });

  it('offers Report a problem only where the build names a repository', () => {
    const found = (issueRepositoryUrl: string | null) =>
      matchingSettingsSections(
        'report a problem',
        text,
        hiddenSettingsParts({ issueRepositoryUrl }),
      ).map(({ part }) => part?.id);

    expect(found('https://github.com/o/r')).toEqual(['report-a-problem']);
    expect(found(null)).toEqual([]);
  });

  it('does not repeat a section as its own part', () => {
    const results = matchingSettingsSections('notifications', text);
    expect(results.map(({ part }) => part)).toEqual([undefined]);
  });
});
