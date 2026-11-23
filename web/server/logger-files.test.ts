// The test run keeps log lines off disk (DOCVAULT_LOG_FILES in vite.config.ts). One
// fabricated line, in a temp data folder so a broken switch can't reach the real data/logs.
import { afterAll, expect, test, vi } from 'vite-plus/test';
import { promises as fsp, rmSync } from 'node:fs';

const dataDir = vi.hoisted(() => {
  const os = require('node:os') as typeof import('node:os');
  const p = require('node:path') as typeof import('node:path');
  const dir = p.join(os.tmpdir(), `docvault-logger-files-${Date.now()}`);
  process.env.DOCVAULT_DATA_DIR = dir;
  return dir;
});

import { createLogger, getRecentLogs } from './logger.js';

afterAll(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

test('the test run keeps log lines in memory and writes no log files', async () => {
  expect(process.env.DOCVAULT_LOG_FILES, 'set by test.env in vite.config.ts').toBe('off');
  const mkdir = vi.spyOn(fsp, 'mkdir');
  const appendFile = vi.spyOn(fsp, 'appendFile');

  createLogger('Probe').info('fabricated probe line');
  // A queued disk write starts in a microtask; one timer turn lets it reach the fs calls.
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(
    getRecentLogs().some((e) => e.message === 'fabricated probe line'),
    'the line is still kept in memory'
  ).toBe(true);
  expect(mkdir, 'no log folder created').not.toHaveBeenCalled();
  expect(appendFile, 'no log line appended').not.toHaveBeenCalled();
});
