/**
 * @fileoverview Outage contract for TVmaze routes without more specific recovery.
 * @module mcp-server/tools/definitions/source-unavailable
 */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';

/** Service failures retain the upstream wait in seconds when one was supplied. */
export const sourceUnavailable = {
  reason: 'source_unavailable',
  code: JsonRpcErrorCode.ServiceUnavailable,
  when: 'TVmaze is unavailable, rate-limited or returned an unreadable response.',
  recovery: 'Wait for the indicated retry delay or a few seconds, then repeat the same call.',
  retryable: true,
  thrownBy: 'service',
} as const;
