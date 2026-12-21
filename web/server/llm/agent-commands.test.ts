// Pure string checks on synthetic command lines; nothing is executed.
import { describe, expect, test } from 'vite-plus/test';
import { checkCommand, isAllowedPath, tokenizeCommand } from './agent-commands.js';

const scope = { viewDir: '/tmp/view', dataDir: '/data', home: '/data/.antigravity' };
const allowed = (line: string, cwd?: string) => checkCommand(line, scope, cwd).ok;

describe('checkCommand', () => {
  test.each([
    'ls',
    'ls -la acme-llc/',
    'find -L . -name "*.pdf"',
    "find -L acme-llc -iname '*statement*' -newer acme-llc/2025",
    'grep -R -n -i "ending balance" acme-llc',
    'grep -R --include=*.json balance .',
    'cat acme-llc/2026/bank-statement.txt',
    'head -n 40 "acme-llc/2026/Bank Statement.txt"',
    'tail -n 20 acme-llc/notes.txt',
    'wc -l acme-llc/notes.txt',
    'stat acme-llc',
    'du -sh acme-llc',
    'pdfinfo acme-llc/2026/statement.pdf',
    'pdftotext -layout acme-llc/2026/statement.pdf -',
    'cat /data/acme-llc/2026/bank-statement.txt',
    'ls /tmp/view/acme-llc',
  ])('allows %s', (line) => {
    expect(checkCommand(line, scope)).toEqual({ ok: true });
  });

  test.each([
    // shell syntax that chains, redirects, substitutes or expands
    ['ls > listing.txt', /shell syntax/],
    ['ls >> listing.txt', /shell syntax/],
    ['cat a.txt | head', /shell syntax/],
    ['ls && rm -rf acme-llc', /shell syntax/],
    ['ls; rm x', /shell syntax/],
    ['cat $(echo x)', /shell syntax/],
    ['cat `echo x`', /shell syntax/],
    ['cat $HOME/x', /shell syntax/],
    ['ls\nrm x', /shell syntax/],
    ['cat a\\ b', /shell syntax/],
    ['ls # comment', /shell syntax/],
    // programs that write or run things
    ['rm -rf acme-llc', /not one of the read-only commands/],
    ['/bin/ls', /not one of the read-only commands/],
    ['FOO=bar ls', /not one of the read-only commands/],
    ['sed -i s/a/b/ notes.txt', /not one of the read-only commands/],
    ['find . -delete', /writes, runs programs/],
    ['find . -exec rm {} +', /shell syntax|writes, runs programs/],
    ['find . -fprint out.txt', /writes, runs programs/],
    ['tail -f notes.txt', /never ends/],
    ['tail -nF 5 notes.txt', /never ends/],
    ['pdftotext acme-llc/statement.pdf out.txt', /must end with "-"/],
    ['pdftotext acme-llc/statement.pdf', /must end with "-"/],
    // paths out of the folder or at credentials
    ['cat acme-llc/../.docvault-settings.json', /climbs out/],
    ['cat ../outside.txt', /climbs out/],
    ['cat ~/.gemini/antigravity-cli/antigravity-oauth-token', /home folder/],
    ['cat /data/.docvault-settings.json', /outside the allowed data/],
    ['cat /data/.codex/auth.json', /outside the allowed data/],
    ['cat /data//.rclone.conf', /outside the allowed data/],
    ['cat /data/./.antigravity/x', /outside the allowed data/],
    ['grep -r token /data', /outside the allowed data/],
    ['grep -r token /data/', /outside the allowed data/],
    ['head -n 3 /proc/1/environ', /outside the allowed data/],
    ['cat /etc/passwd', /outside the allowed data/],
    ['ls /data/*', /wildcard/],
    ['grep --file=/etc/passwd x acme-llc', /flag names a path/],
    ['grep -f/etc/passwd x acme-llc', /flag names a path/],
    // malformed
    ['', /empty/],
    ['cat "unterminated', /unbalanced quotes/],
    ['x'.repeat(2001), /too long/],
  ])('refuses %s', (line, reason) => {
    const verdict = checkCommand(line, scope);
    expect(verdict.ok).toBe(false);
    expect(verdict.ok ? '' : verdict.reason).toMatch(reason);
  });

  test('checks the working folder too', () => {
    expect(allowed('ls', '/tmp/view/acme-llc')).toBe(true);
    expect(allowed('ls', 'acme-llc')).toBe(true);
    expect(allowed('ls', '/data')).toBe(false);
    expect(allowed('ls', '/')).toBe(false);
  });

  test('reasons never repeat the arguments (they go to the server log)', () => {
    const verdict = checkCommand('grep -r "John Doe" /data', scope);
    expect(verdict.ok ? '' : verdict.reason).not.toContain('John Doe');
  });
});

describe('isAllowedPath', () => {
  test.each([
    ['/tmp/view', true],
    ['acme-llc/2026/x.pdf', true],
    ['/data/acme-llc', true],
    ['/data', false],
    ['/data/.docvault-settings.json', false],
    ['/data/.antigravity', false],
    ['.codex/auth.json', false],
    ['/tmp/view/acme-llc/../other-entity', true],
    ['/tmp/view/../data/acme-llc', false],
    ['/tmp/view/../../etc', false],
  ])('%s → %s', (p, expected) => {
    expect(isAllowedPath(p, scope)).toBe(expected);
  });

  test('a home outside the data folder is still off limits', () => {
    expect(isAllowedPath('/srv/agy/token', { ...scope, home: '/srv/agy' })).toBe(false);
  });
});

describe('tokenizeCommand', () => {
  test('splits on spaces and keeps quoted spaces', () => {
    expect(tokenizeCommand(`grep -R "ending balance" 'Acme LLC'`)).toEqual([
      'grep',
      '-R',
      'ending balance',
      'Acme LLC',
    ]);
    expect(tokenizeCommand('ls   -la  ')).toEqual(['ls', '-la']);
    expect(tokenizeCommand('cat ""')).toEqual(['cat', '']);
    expect(tokenizeCommand(`cat 'open`)).toBeNull();
  });
});
