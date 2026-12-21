// The view of the data folder that chat agents (Codex, Antigravity) work in.
// Each top-level entry is symlinked into a fresh temp dir, except the entries
// that hold credentials, so an agent's native file tools never list them.
// Codex enforces read-only through its sandbox; Antigravity through deny rules
// (antigravity.ts). The view only decides what an agent can find.

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { DATA_DIR } from '../data.js';

/**
 * Data-folder entries no agent may see: DocVault's settings (API keys and
 * exchange secrets), each agent's own sign-in, the Dropbox credentials, and
 * the encrypted off-site backup, which bundles all of the above.
 */
export const AGENT_HIDDEN_ENTRIES: ReadonlySet<string> = new Set([
  '.docvault-settings.json',
  '.codex',
  '.antigravity',
  '.rclone.conf',
  '.docvault-config-backup.enc',
]);

/**
 * Build the view under the OS temp dir. Rebuilt per turn, so newly added
 * entities and documents show up; the caller removes it when the turn ends.
 */
export async function buildAgentDataView(prefix: string, dataDir = DATA_DIR): Promise<string> {
  const viewDir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    for (const entry of await fs.readdir(dataDir)) {
      if (AGENT_HIDDEN_ENTRIES.has(entry)) continue;
      await fs.symlink(path.join(dataDir, entry), path.join(viewDir, entry));
    }
  } catch (error) {
    await fs.rm(viewDir, { recursive: true, force: true });
    throw error;
  }
  return viewDir;
}
