import axe from 'axe-core';
import type { Page } from '@playwright/test';

interface AxeNodeResult {
  readonly html: string;
  readonly target: readonly (string | readonly string[])[];
}

interface AxeRuleResult {
  readonly help: string;
  readonly helpUrl: string;
  readonly id: string;
  readonly nodes: readonly AxeNodeResult[];
}

export interface AxeScan {
  readonly incomplete: readonly AxeRuleResult[];
  readonly violations: readonly AxeRuleResult[];
}

interface AxeBrowserApi {
  configure(config: {
    readonly rules: readonly {
      readonly enabled: boolean;
      readonly id: string;
    }[];
  }): void;
  run(context: Element | AxeContext): Promise<AxeScan>;
}

interface AxeContext {
  readonly exclude: readonly (readonly string[])[];
  readonly include: readonly (readonly string[])[];
}

export async function runAxe(
  page: Page,
  excludedSelectors: readonly string[] = [],
  landmarks = false,
): Promise<AxeScan> {
  // Storybook's a11y addon dynamically imports Axe after a story renders. Keep the
  // injected object instead of reading window.axe in a later browser call: the addon
  // may replace that global and begin its own scan in between.
  const browserAxe = await page.evaluateHandle<AxeBrowserApi>(
    `${axe.source}; window.axe`,
  );
  try {
    return await browserAxe.evaluate(
      async (instance, { selectors, landmarks }) => {
        // Story canvases are fragments, so only an application screen needs landmarks.
        instance.configure({ rules: [{ id: 'region', enabled: landmarks }] });
        const context =
          selectors.length === 0
            ? document.body
            : {
                include: [['body']],
                exclude: selectors.map((selector) => [selector]),
              };
        const { incomplete, violations } = await instance.run(context);
        return { incomplete, violations };
      },
      { selectors: excludedSelectors, landmarks },
    );
  } finally {
    await browserAxe.dispose();
  }
}

export function formatAxeResults(results: readonly AxeRuleResult[]): string[] {
  return results.flatMap((result) =>
    result.nodes.map(
      (node) =>
        `${result.id}: ${result.help} at ${JSON.stringify(node.target)} (${node.html}) — ${result.helpUrl}`,
    ),
  );
}
