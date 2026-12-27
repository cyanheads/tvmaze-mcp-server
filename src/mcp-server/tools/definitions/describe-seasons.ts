/**
 * @fileoverview Available season numbers for season lookup errors.
 * @module mcp-server/tools/definitions/describe-seasons
 */
import type { Season } from '@/services/tvmaze/types.js';

/** `1-8` for a contiguous run, `1, 3, 7` otherwise, `none` for a show with no seasons. */
export function describeSeasons(seasons: Season[]): string {
  if (seasons.length === 0) return 'none';
  const numbers = seasons.map((season) => season.number).sort((a, b) => a - b);
  const first = numbers.at(0) ?? 0;
  const last = numbers.at(-1) ?? 0;
  const contiguous = numbers.length === last - first + 1;
  return contiguous && numbers.length > 1 ? `${first}-${last}` : numbers.join(', ');
}
