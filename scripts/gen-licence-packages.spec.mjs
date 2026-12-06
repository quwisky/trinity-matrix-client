import { describe, expect, it } from 'vitest';
import { renderPackages } from './gen-licence-packages.mjs';

const render = (entries) => JSON.parse(renderPackages(entries));

describe('renderPackages', () => {
  it('keeps the higher of two installed versions, with names in order', () => {
    const text = renderPackages([
      { name: 'tslib', version: '2.8.1' },
      { name: 'rxjs', version: '7.8.2' },
      { name: 'tslib', version: '2.10.0' },
    ]);
    expect(text).toBe(
      '{"rxjs":{"version":"7.8.2"},"tslib":{"version":"2.10.0"}}\n',
    );
  });

  it('ranks a release above its own prerelease, whatever the order', () => {
    const versions = (...list) =>
      render(list.map((version) => ({ name: 'a', version }))).a.version;
    expect(versions('1.0.0-next.1', '1.0.0')).toBe('1.0.0');
    expect(versions('1.0.0', '1.0.0-next.1')).toBe('1.0.0');
    expect(versions('1.0.0', '1.1.0-next.1')).toBe('1.1.0-next.1');
    expect(versions('1.0.0-next.10', '1.0.0-next.9')).toBe('1.0.0-next.10');
  });

  it.each([
    ['https://github.com/ReactiveX/rxjs', 'https://github.com/ReactiveX/rxjs'],
    [
      { type: 'git', url: 'git+https://github.com/angular/angular.git' },
      'https://github.com/angular/angular',
    ],
    [{ url: 'git://github.com/a/b.git' }, 'https://github.com/a/b'],
    [{ url: 'git+ssh://git@github.com/a/b.git' }, 'https://github.com/a/b'],
    ['github:owner/repo', 'https://github.com/owner/repo'],
    ['owner/repo', 'https://github.com/owner/repo'],
  ])('reads the source from repository %j', (repository, source) => {
    expect(render([{ name: 'a', version: '1.0.0', repository }])).toEqual({
      a: { version: '1.0.0', source },
    });
  });

  it('uses the homepage when there is no usable repository, or no source at all', () => {
    expect(
      render([
        { name: 'a', version: '1.0.0', homepage: 'https://a.example' },
        {
          name: 'b',
          version: '1.0.0',
          repository: 'javascript:alert(1)',
          homepage: 'ftp://b.example',
        },
        { name: 'c', version: '1.0.0' },
      ]),
    ).toEqual({
      a: { version: '1.0.0', source: 'https://a.example' },
      b: { version: '1.0.0' },
      c: { version: '1.0.0' },
    });
  });
});
