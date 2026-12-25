import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  workspaceRoot,
  read as source,
  productionSources,
} from './workspace-sources.mjs';

const timelineRoot = 'libs/data-access/timeline/src/lib';
const utilEntrypoint = 'libs/util/matrix/src/index.ts';
const utilMessageView = 'libs/util/matrix/src/lib/message-view.ts';

/**
 * Freeze the Message Presentation boundary introduced by #305.
 *
 * Every displayable event crosses the defensive Matrix normalizer and immutable presenter.
 * Media source material is replaced by the Media Pipeline's opaque presentation reference
 * before leaving data access; no util-layer compatibility projection remains.
 */
describe('Message Presentation production boundary', () => {
  it('keeps the public presentation model in timeline data-access', () => {
    const retiredNames = new Set([
      'MessageView',
      'ReactionView',
      'MessageShield',
      'isEditableMessage',
      'isQuotableMessage',
    ]);
    const utilImports =
      /import\s+(?:type\s+)?{([^}]*)}\s+from\s+['"]@trinity\/util\/matrix['"]/g;
    const bypasses = productionSources.filter((file) =>
      [...source(file).matchAll(utilImports)].some((match) =>
        match[1]
          .split(',')
          .map(
            (name) =>
              name
                .trim()
                .replace(/^type\s+/, '')
                .split(/\s+as\s+/)[0],
          )
          .some((name) => retiredNames.has(name)),
      ),
    );

    expect(bypasses).toEqual([]);
    expect(source('libs/data-access/timeline/src/index.ts')).toContain(
      "export * from './lib/message-presentation';",
    );
  });

  it('routes both timeline surfaces through the single projection entrypoint', () => {
    expect(source(`${timelineRoot}/timeline.service.ts`)).toMatch(
      /projectMessage\(\s*client,\s*room,\s*e,\s*(?:null|shield),\s*this\.encryption\.isEncrypted\(room\),\s*this\.mediaPipeline,\s*this\.spoiler,?\s*\)/,
    );
    expect(source(`${timelineRoot}/threads.service.ts`)).toMatch(
      /projectMessage\(\s*client,\s*room,\s*e,\s*shield,\s*roomEncrypted,\s*this\.mediaPipeline,\s*this\.spoiler,\s*\)/,
    );

    const projection = source(`${timelineRoot}/project-message.ts`);
    expect(projection).toMatch(
      /normalizeTimelineEvent\(\s*client,\s*room,\s*event,\s*shield,\s*roomEncrypted,\s*spoiler,?\s*\)/,
    );
    expect(projection).toContain('presentNormalizedTimelineEvent(normalized');
    // Whether a row shows its edit is decided in one place, never passed in or fixed.
    expect(source(`${timelineRoot}/normalize-timeline-event.ts`)).toContain(
      'showsEdit(event)',
    );
    expect(projection).toContain('presentMedia.present(media, client)');
  });

  it('does not restore the retired util text or system-event API', () => {
    const entrypoint = source(utilEntrypoint);
    const utilProjection = source(utilMessageView);

    expect(entrypoint).not.toContain("export * from './lib/timeline-event';");
    expect(
      existsSync(
        join(workspaceRoot, `${timelineRoot}/message-presentation.ts`),
      ),
    ).toBe(true);
    expect(
      existsSync(
        join(workspaceRoot, `${timelineRoot}/normalize-timeline-event.ts`),
      ),
    ).toBe(true);
    expect(
      existsSync(
        join(workspaceRoot, 'libs/util/matrix/src/lib/timeline-event.ts'),
      ),
    ).toBe(false);
    expect(utilProjection).not.toMatch(
      /export (?:function|interface) (?:buildMessageView|safeBuildMessageView|MessageView)\b/,
    );
    expect(utilProjection).not.toMatch(
      /case ['"]m\.(?:text|emote|notice)['"]:/,
    );
    expect(utilProjection).not.toMatch(
      /\b(?:buildLegacyMessageView|LegacyMessageView)\b/,
    );
  });

  it('keeps syntax highlighting lazy and feature-local', () => {
    const paths = source('tsconfig.base.json');
    const contract = source('architecture/contract.json');
    const folder = 'libs/feature/rooms/src/lib/message-presentation';
    const directive = source(`${folder}/code-highlight.directive.ts`);
    // The main-thread highlighter is the worker's fallback, loaded on demand by its owner.
    const fallback = source(`${folder}/code-highlight.worker-client.ts`);

    expect(paths).not.toContain('@trinity/util/matrix/code-highlight');
    expect(contract).not.toContain('@trinity/util/matrix/code-highlight');
    expect(fallback).toContain("import('./code-highlight')");
    // Any static import or re-export of the highlighter, one-line or wrapped, by any relative path.
    const staticHighlighter =
      /\b(?:import|export)\b[^;]*?\bfrom\s*['"][^'"]*\/code-highlight['"]|\bimport\s*['"][^'"]*\/code-highlight['"]/s;
    expect(
      productionSources.filter((file) => staticHighlighter.test(source(file))),
    ).toEqual([]);
    // highlight.js itself reaches the page only through the worker and that lazy fallback.
    expect(directive).not.toMatch(/from 'highlight\.js/);
  });
});
