#!/usr/bin/env node
/**
 * @fileoverview Build or replace the local show index without starting MCP.
 * @module mirror-init
 */
import { config } from '@cyanheads/mcp-ts-core/config';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { disposeShowIndex, getShowIndex } from './services/tvmaze/show-index.js';
import { disposeTvmazeService, initTvmazeService } from './services/tvmaze/tvmaze-service.js';

await logger.initialize(config.logLevel, 'stdio');
try {
  initTvmazeService();
  await getShowIndex().sync();
} finally {
  await disposeShowIndex();
  disposeTvmazeService();
  await logger.close();
}
