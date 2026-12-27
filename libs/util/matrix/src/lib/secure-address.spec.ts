import { describe, expect, it } from 'vitest';
import { isSecureAddress } from './secure-address';

describe('isSecureAddress', () => {
  it.each([
    'https://hs.example',
    'https://192.168.1.5:8448',
    'http://localhost:8008',
    'http://127.0.0.1:8008',
    'http://127.1.2.3',
    'http://[::1]:8008',
  ])('accepts %s', (address) => {
    expect(isSecureAddress(address)).toBe(true);
  });

  it.each([
    'http://hs.example',
    'http://192.168.1.5:8008',
    'http://localhost.example',
    'http://127.0.0.1.example',
    'http://localhost@hs.example',
    'ftp://localhost',
    'hs.example',
    '',
  ])('refuses %s', (address) => {
    expect(isSecureAddress(address)).toBe(false);
  });
});
