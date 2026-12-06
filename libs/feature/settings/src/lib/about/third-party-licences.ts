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

/** `absent`: this build carries no licence data (a development build). */
export type ThirdPartyLicences =
  | {
      readonly kind: 'loaded';
      readonly components: readonly ThirdPartyComponent[];
    }
  | { readonly kind: 'absent' }
  | { readonly kind: 'failed' };

const BLOCK_SEPARATOR = /^-{80}$/m;
const BLOCK = /^\n?Package: (.+)\nLicense: "(.+)"\n\n?([\s\S]*)$/;

/** Reads the `3rdpartylicenses.txt` the Angular production build writes. */
export function parseAngularLicences(text: string): ThirdPartyComponent[] {
  const components: ThirdPartyComponent[] = [];
  for (const block of text.split(BLOCK_SEPARATOR)) {
    const match = BLOCK.exec(block);
    if (!match) continue;
    components.push({
      name: match[1].trim(),
      license: match[2].replace(/^\((.*)\)$/, '$1'),
      group: 'app',
      text: match[3].trimEnd(),
    });
  }
  return components;
}

/** The licence data in the renderer bundle; nothing here leaves the app's own origin. */
@Injectable()
export class ThirdPartyLicencesService {
  async load(): Promise<ThirdPartyLicences> {
    const file = await bundled('3rdpartylicenses.txt');
    if (file === 'failed') return { kind: 'failed' };
    // A host that answers an unknown path with the app shell gives no blocks either.
    const components = file === null ? [] : parseAngularLicences(file);
    return components.length
      ? { kind: 'loaded', components }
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
