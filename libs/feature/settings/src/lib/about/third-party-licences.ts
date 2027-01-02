import { Injectable } from '@angular/core';

/** Where a component ships: every host, the native crypto library, or one platform. */
export type ThirdPartyGroup = 'app' | 'crypto' | 'android' | 'ios' | 'desktop';

export interface ThirdPartyComponent {
  readonly name: string;
  readonly version?: string;
  /** The SPDX expression as the component declares it. */
  readonly license: string;
  readonly group: ThirdPartyGroup;
  readonly source?: string;
  readonly text: string;
}

/** `absent`: this build carries no licence data at all. */
export type ThirdPartyLicences =
  | {
      readonly kind: 'loaded';
      readonly components: readonly ThirdPartyComponent[];
      /** False in a development build, which has no `3rdpartylicenses.txt`. */
      readonly appIncluded: boolean;
    }
  | { readonly kind: 'absent' }
  | { readonly kind: 'failed' };

// A licence text may itself hold a line of 80 dashes; a separator is one before a package.
const BLOCK_SEPARATOR = /^-{80}$(?=\nPackage: |\s*(?![\s\S]))/m;
const BLOCK = /^\n?Package: (.+)\nLicense: "(.+)"\n\n?([\s\S]*)$/;

/** Reads the `3rdpartylicenses.txt` the Angular production build writes. */
export function parseAngularLicences(text: string): ThirdPartyComponent[] {
  const components: ThirdPartyComponent[] = [];
  for (const block of text.replace(/\r\n/g, '\n').split(BLOCK_SEPARATOR)) {
    const match = BLOCK.exec(block);
    if (!match) continue;
    components.push({
      name: match[1].trim(),
      license: withoutOuterParentheses(match[2]),
      group: 'app',
      text: match[3].trimEnd(),
    });
  }
  return components;
}

/** `(MIT OR Apache-2.0)` loses its parentheses; `(MIT) OR (Apache-2.0)` keeps them. */
function withoutOuterParentheses(expression: string): string {
  if (!expression.startsWith('(') || !expression.endsWith(')'))
    return expression;
  let depth = 0;
  for (const character of expression.slice(0, -1)) {
    if (character === '(') depth++;
    else if (character === ')' && --depth === 0) return expression;
  }
  return expression.slice(1, -1);
}

const NATIVE_GROUPS: readonly unknown[] = [
  'app',
  'crypto',
  'android',
  'ios',
  'desktop',
];
const TEXT_SEPARATOR = `\n\n${'-'.repeat(40)}\n\n`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;
const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined;
const link = (value: unknown): string | undefined =>
  typeof value === 'string' && value.startsWith('https://') ? value : undefined;

function parseJson(file: string | null): unknown {
  try {
    return file === null ? null : JSON.parse(file);
  } catch {
    // A host that answers an unknown path with the app shell.
    return null;
  }
}

/**
 * Reads `assets/licences/native.json` (scripts/third-party-licenses.mjs). A component whose
 * shape or texts cannot be read is left out; the rest stay.
 */
export function parseNativeLicences(
  file: string | null,
): ThirdPartyComponent[] {
  const asset = parseJson(file);
  if (!isRecord(asset) || !isRecord(asset['texts'])) return [];
  const texts = asset['texts'];
  const listed: unknown[] = Array.isArray(asset['components'])
    ? asset['components']
    : [];
  const components: ThirdPartyComponent[] = [];
  for (const entry of listed) {
    if (!isRecord(entry) || !Array.isArray(entry['texts'])) continue;
    const name = text(entry['name']);
    const license = text(entry['license']);
    const group = entry['group'];
    const parts = entry['texts'].map((id) => text(texts[String(id)]));
    if (!name || !license || !NATIVE_GROUPS.includes(group)) continue;
    if (parts.length === 0 || parts.includes(undefined)) continue;
    components.push({
      name,
      version: text(entry['version']),
      license,
      group: group as ThirdPartyGroup,
      source: link(entry['source']),
      text: parts.join(TEXT_SEPARATOR),
    });
  }
  return components;
}

/** Adds the version and source link `assets/licences/packages.json` has for a package. */
function withPackageDetails(
  components: ThirdPartyComponent[],
  file: string | null,
): ThirdPartyComponent[] {
  const packages = parseJson(file);
  if (!isRecord(packages)) return components;
  return components.map((component) => {
    const details = packages[component.name];
    return isRecord(details)
      ? {
          ...component,
          version: text(details['version']),
          source: link(details['source']),
        }
      : component;
  });
}

/** The licence data in the renderer bundle; nothing here leaves the app's own origin. */
@Injectable()
export class ThirdPartyLicencesService {
  async load(): Promise<ThirdPartyLicences> {
    const [file, native, packages] = await Promise.all([
      bundled('3rdpartylicenses.txt'),
      bundled('assets/licences/native.json'),
      bundled('assets/licences/packages.json'),
    ]);
    if (file === 'failed' || native === 'failed') return { kind: 'failed' };
    // A host that answers an unknown path with the app shell gives no blocks either.
    const app = withPackageDetails(
      file === null ? [] : parseAngularLicences(file),
      packages === 'failed' ? null : packages,
    );
    const components = [...app, ...parseNativeLicences(native)];
    return components.length
      ? { kind: 'loaded', components, appIncluded: app.length > 0 }
      : { kind: 'absent' };
  }

  async trinityLicence(): Promise<string | null> {
    const file = await bundled('assets/licences/trinity.txt');
    return typeof file === 'string' && file.startsWith('MIT License')
      ? file
      : null;
  }
}

/** A file beside `index.html`: its text, null when the build has none, or `failed`. */
async function bundled(path: string): Promise<string | null | 'failed'> {
  try {
    const response = await fetch(new URL(path, document.baseURI));
    if (response.status === 404) return null;
    return response.ok ? await response.text() : 'failed';
  } catch {
    return 'failed';
  }
}
