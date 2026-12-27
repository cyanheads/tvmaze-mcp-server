/**
 * @fileoverview Local comparison across names, channels and mixed scripts.
 * @module tests/services/tvmaze/fold-name.test
 */
import { expect, it } from 'vitest';
import { foldChannel, foldName } from '@/services/tvmaze/fold-name.js';

it.each([
  ['Ø Ł Đ ß Æ Œ Ð Þ ı', 'o l d ss ae oe d th i'],
  ['  A\u0301LVARO\r\n  Morte  ', 'alvaro morte'],
  ['“D’Angelo” — Jean‑Luc', '"d\'angelo" - jean-luc'],
  ['É й किरण が', 'e й किरण が'],
])('folds the spelling of %s', (source, key) => expect(foldName(source)).toBe(key));

it.each([
  ['が', 'か'],
  ['किरण', 'करण'],
  ['й', 'и'],
  ['①', '1'],
  ['Disney+', 'Disney Plus'],
])('keeps %s distinct from %s outside channel matching', (a, b) =>
  expect(foldName(a)).not.toBe(foldName(b)),
);
it('expands plus as a channel word only', () => {
  expect(foldChannel(' Télé+   HD ')).toBe('tele plus hd');
  expect(foldChannel('Télé Plus HD')).toBe('tele plus hd');
  expect(foldChannel('ABC')).not.toBe(foldChannel('ABC News Live'));
});
