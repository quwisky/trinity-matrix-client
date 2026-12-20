import '@testing-library/jest-dom/vitest';
import { beforeAll } from 'vitest';
import { loadMarkdownRenderer } from './lib/markdown-render';

// The markdown engine is a lazy chunk; specs call the synchronous renderer directly.
beforeAll(() => loadMarkdownRenderer());
