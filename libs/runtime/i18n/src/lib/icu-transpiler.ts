import {
  type EnvironmentProviders,
  Injectable,
  Injector,
  inject,
} from '@angular/core';
import {
  provideTranslocoTranspiler,
  TRANSLOCO_CONFIG,
  TranslocoService,
  type TranslocoTranspiler,
  type TranspileParams,
} from '@jsverse/transloco';
import { IntlMessageFormat } from 'intl-messageformat';

import { SOURCE_LANGUAGE } from './supported-languages';

/**
 * Formats ICU messages, rendering the source-language message when a translation fails.
 * Outside dev mode a message that renders in neither language shows its key instead of throwing.
 */
@Injectable()
class IcuTranspiler implements TranslocoTranspiler {
  private readonly config = inject(TRANSLOCO_CONFIG);
  private readonly injector = inject(Injector);
  private readonly formats = new Map<string, IntlMessageFormat>();
  private readonly reportedKeys = new Set<string>();
  private lang: string = SOURCE_LANGUAGE;

  transpile(params: TranspileParams): unknown {
    try {
      return this.format(params);
    } catch (error) {
      try {
        return this.formatSource(params, error);
      } catch (sourceError) {
        if (!this.config.prodMode) {
          throw sourceError;
        }
        return params.key;
      }
    }
  }

  onLangChanged(lang: string): void {
    this.lang = lang;
  }

  private format({ value, params }: TranspileParams): unknown {
    if (typeof value !== 'string' || !/[{}']/.test(value)) {
      return value;
    }
    const cacheKey = `${this.lang}\u0000${value}`;
    let message = this.formats.get(cacheKey);
    if (!message) {
      // Interprets the parsed AST: compiling to code would need `unsafe-eval`, which the CSP forbids.
      message = new IntlMessageFormat(value, this.lang, undefined, {
        ignoreTag: true,
      });
      this.formats.set(cacheKey, message);
    }
    return message.format(params);
  }

  private formatSource(params: TranspileParams, error: unknown): unknown {
    // TranslocoService depends on this transpiler, so it can only be resolved lazily.
    const source = this.injector
      .get(TranslocoService)
      .getTranslation(SOURCE_LANGUAGE);
    if (params.translation === source || !(params.key in source)) {
      throw error;
    }
    if (!this.config.prodMode && !this.reportedKeys.has(params.key)) {
      this.reportedKeys.add(params.key);
      console.warn(
        `Malformed translation for "${params.key}"; rendering the ${SOURCE_LANGUAGE} message.`,
        error,
      );
    }
    return this.format({
      ...params,
      value: source[params.key],
      translation: source,
    });
  }
}

export function provideIcuTranspiler(): EnvironmentProviders {
  return provideTranslocoTranspiler(IcuTranspiler);
}
