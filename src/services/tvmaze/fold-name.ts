/**
 * @fileoverview Comparison keys for local TVmaze filters. Display strings stay verbatim.
 * @module services/tvmaze/fold-name
 */

const latin = new Map([
  ['ø', 'o'],
  ['ł', 'l'],
  ['đ', 'd'],
  ['ß', 'ss'],
  ['æ', 'ae'],
  ['œ', 'oe'],
  ['ð', 'd'],
  ['þ', 'th'],
  ['ı', 'i'],
]);

/** Remove accent marks on Latin letters only. Other scripts need their marks to distinguish letters. */
export function foldName(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC')
    .replace(/[øłđßæœðþı]/gu, (letter) => latin.get(letter) ?? letter)
    .replace(/[‘’‚‛ʼ]/gu, "'")
    .replace(/[“”„‟]/gu, '"')
    .replace(/\p{Dash}/gu, '-')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** A plus sign in a carrier name is a word, including when attached to the brand. */
export function foldChannel(value: string): string {
  return foldName(value.replaceAll('+', ' plus '));
}
