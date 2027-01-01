import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHANNEL_IDENTITY } from './release-channel';

const electronRoot = join(import.meta.dirname, '..');

describe('desktop app identity', () => {
  it('keeps the name Electron files the safeStorage key under, whatever name the app shows', () => {
    const pkg = JSON.parse(
      readFileSync(join(electronRoot, 'package.json'), 'utf8'),
    );
    const builder = readFileSync(
      join(electronRoot, 'electron-builder.yml'),
      'utf8',
    );
    expect(pkg.productName).toBe('Trinity');
    expect(pkg.productName).toBe(CHANNEL_IDENTITY.stable.internalName);
    expect(builder).toMatch(/^productName: Trinity Chat$/m);
    // The workspace package name stays: Nx and pnpm address the project by it.
    expect(pkg.name).toBe('trinity-desktop');
  });

  it('describes the app for users, since Linux menus and Windows file properties show it', () => {
    const pkg = JSON.parse(
      readFileSync(join(electronRoot, 'package.json'), 'utf8'),
    );
    expect(pkg.description).toBe('End-to-end encrypted Matrix client');
  });
});
