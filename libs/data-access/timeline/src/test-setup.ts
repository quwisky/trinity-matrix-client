import '../../../../test-setup.base';
import { beforeAll } from 'vitest';
import { loadMarkdownRenderer } from '@trinity/util/matrix';

// The markdown engine is a lazy chunk; specs call the synchronous renderer directly.
beforeAll(() => loadMarkdownRenderer());
