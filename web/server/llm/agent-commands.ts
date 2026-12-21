// The shell commands DocVault lets the Antigravity agent run. agy can only
// list folders through its shell tool, and its command sandbox needs kernel
// namespaces that a Docker container doesn't have (and would still let commands
// write to the working folder, which links to the real data). So every command
// asks first, and this check is what stands between it and a write:
//
//   • one program from a fixed list of read-only tools, by bare name;
//   • no shell syntax at all: pipes, redirects, chains, substitutions,
//     variables, escapes, comments or newlines;
//   • no flag that makes one of those tools write a file or run a program;
//   • no `..`, no `~`, and absolute paths only inside the data view or the
//     data folder, never at a credential entry (AGENT_HIDDEN_ENTRIES).
//
// A relative argument can't leave the view: it has no `..`, and the view holds
// only links to non-secret data-folder entries.

import path from 'node:path';
import { AGENT_HIDDEN_ENTRIES } from './agent-data-view.js';

export interface CommandScope {
  viewDir: string;
  dataDir: string;
  home: string;
}

/** `reason` goes to the server log, so it names rules, never the arguments themselves. */
export type CommandVerdict = { ok: true } | { ok: false; reason: string };

interface ProgramRule {
  /** Flags that write a file, run a program or never return. */
  forbidden?: RegExp;
  /** Required final argument (pdftotext writes to a file unless it is `-`). */
  lastArg?: string;
}

const PROGRAMS: Record<string, ProgramRule> = {
  ls: {},
  cat: {},
  head: {},
  wc: {},
  stat: {},
  du: {},
  grep: {},
  egrep: {},
  fgrep: {},
  pdfinfo: {},
  tail: { forbidden: /^(-[a-zA-Z]*[fF][a-zA-Z]*|--follow(=.*)?|--retry)$/ },
  find: { forbidden: /^-(delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/ },
  pdftotext: { lastArg: '-' },
};

export const READ_ONLY_PROGRAMS: readonly string[] = Object.keys(PROGRAMS);

/** Shell syntax that could chain, redirect, substitute, expand or hide a command. */
const SHELL_SYNTAX = /[;&|<>$`\\(){}!#\r\n\t]/;
const MAX_COMMAND_CHARS = 2000;

/** Split on spaces, honoring single and double quotes; null when a quote is open. */
export function tokenizeCommand(line: string): string[] | null {
  const tokens: string[] = [];
  let current = '';
  let inToken = false;
  let quote: '"' | "'" | null = null;
  for (const ch of line) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
    } else if (ch === ' ') {
      if (inToken) tokens.push(current);
      current = '';
      inToken = false;
    } else {
      current += ch;
      inToken = true;
    }
  }
  if (quote) return null;
  if (inToken) tokens.push(current);
  return tokens;
}

/**
 * Whether an agent may read (or search under) this path. Relative paths count
 * from the view. The view may be searched whole: it holds no credentials. In
 * the data folder only paths under a non-secret entry qualify, because a
 * recursive search from the folder itself would reach the credential files.
 */
export function isAllowedPath(p: string, scope: CommandScope): boolean {
  const resolved = path.resolve(scope.viewDir, p);
  const within = (root: string) => resolved === root || resolved.startsWith(root + path.sep);
  const top = (root: string) => path.relative(root, resolved).split(path.sep)[0] ?? '';
  if (within(scope.home)) return false;
  if (within(scope.viewDir)) return !AGENT_HIDDEN_ENTRIES.has(top(scope.viewDir));
  if (within(scope.dataDir)) {
    const entry = top(scope.dataDir);
    return entry !== '' && !AGENT_HIDDEN_ENTRIES.has(entry);
  }
  return false;
}

function checkArgument(token: string, scope: CommandScope): string | null {
  if (token.includes('..')) return 'an argument climbs out of the folder (..)';
  if (token.startsWith('~')) return 'an argument points into a home folder (~)';
  if (token.startsWith('-')) {
    // A flag may carry a path (--file=/x, -f/x); only plain flags may.
    return token.includes('/') ? 'a flag names a path' : null;
  }
  if (token.startsWith('/')) {
    if (/[*?[]/.test(token)) return 'an absolute path uses a wildcard';
    if (!isAllowedPath(token, scope)) return 'an absolute path is outside the allowed data';
  }
  return null;
}

/** Whether DocVault lets the agent run this command line, and if not, why. */
export function checkCommand(line: string, scope: CommandScope, cwd?: string): CommandVerdict {
  const trimmed = line.trim();
  if (!trimmed) return { ok: false, reason: 'empty command' };
  if (trimmed.length > MAX_COMMAND_CHARS) return { ok: false, reason: 'command is too long' };
  if (SHELL_SYNTAX.test(trimmed)) {
    return {
      ok: false,
      reason: 'shell syntax (pipes, redirects, chains, variables) is not allowed',
    };
  }
  if (cwd && !isAllowedPath(cwd, scope)) {
    return { ok: false, reason: 'the working folder is outside the allowed data' };
  }
  const tokens = tokenizeCommand(trimmed);
  if (!tokens || tokens.length === 0) return { ok: false, reason: 'unbalanced quotes' };
  const [program, ...args] = tokens;
  const rule = PROGRAMS[program!];
  if (!rule) return { ok: false, reason: 'not one of the read-only commands' };
  for (const arg of args) {
    if (rule.forbidden?.test(arg)) {
      return {
        ok: false,
        reason: `${program} with a flag that writes, runs programs or never ends`,
      };
    }
    const problem = checkArgument(arg, scope);
    if (problem) return { ok: false, reason: problem };
  }
  if (rule.lastArg !== undefined && args.at(-1) !== rule.lastArg) {
    return {
      ok: false,
      reason: `${program} must end with "${rule.lastArg}" (print, never write a file)`,
    };
  }
  return { ok: true };
}
