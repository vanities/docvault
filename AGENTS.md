<!--VITE PLUS START-->

# Using Vite+, the Unified Toolchain for the Web

This project is using Vite+, a unified toolchain built on top of Vite, Rolldown, Vitest, tsdown, Oxlint, Oxfmt, and Vite Task. Vite+ wraps runtime management, package management, and frontend tooling in a single global CLI called `vp`. Vite+ is distinct from Vite, but it invokes Vite through `vp dev` and `vp build`.

## Vite+ Workflow

`vp` is a global binary that handles the full development lifecycle. Run `vp help` to print a list of commands and `vp <command> --help` for information about a specific command.

### Start

- create - Create a new project from a template
- migrate - Migrate an existing project to Vite+
- config - Configure hooks and agent integration
- staged - Run linters on staged files
- install (`i`) - Install dependencies
- env - Manage Node.js versions

### Develop

- dev - Run the development server
- check - Run format, lint, and TypeScript type checks
- lint - Lint code
- fmt - Format code
- test - Run tests

### Execute

- run - Run monorepo tasks
- exec - Execute a command from local `node_modules/.bin`
- dlx - Execute a package binary without installing it as a dependency
- cache - Manage the task cache

### Build

- build - Build for production
- pack - Build libraries
- preview - Preview production build

### Manage Dependencies

Vite+ automatically detects and wraps the underlying package manager such as pnpm, npm, or Yarn through the `packageManager` field in `package.json` or package manager-specific lockfiles.

- add - Add packages to dependencies
- remove (`rm`, `un`, `uninstall`) - Remove packages from dependencies
- update (`up`) - Update packages to latest versions
- dedupe - Deduplicate dependencies
- outdated - Check for outdated packages
- list (`ls`) - List installed packages
- why (`explain`) - Show why a package is installed
- info (`view`, `show`) - View package information from the registry
- link (`ln`) / unlink - Manage local package links
- pm - Forward a command to the package manager

### Maintain

- upgrade - Update `vp` itself to the latest version

These commands map to their corresponding tools. For example, `vp dev --port 3000` runs Vite's dev server and works the same as Vite. `vp test` runs JavaScript tests through the bundled Vitest. The version of all tools can be checked using `vp --version`. This is useful when researching documentation, features, and bugs.

## Common Pitfalls

- **Using the package manager directly:** Do not use pnpm, npm, or Yarn directly. Vite+ can handle all package manager operations.
- **Always use Vite commands to run tools:** Don't attempt to run `vp vitest` or `vp oxlint`. They do not exist. Use `vp test` and `vp lint` instead.
- **Running scripts:** Vite+ built-in commands (`vp dev`, `vp build`, `vp test`, etc.) always run the Vite+ built-in tool, not any `package.json` script of the same name. To run a custom script that shares a name with a built-in command, use `vp run <script>`. For example, if you have a custom `dev` script that runs multiple services concurrently, run it with `vp run dev`, not `vp dev` (which always starts Vite's dev server).
- **Do not install Vitest, Oxlint, Oxfmt, or tsdown directly:** Vite+ wraps these tools. They must not be installed directly. You cannot upgrade these tools by installing their latest versions. Always use Vite+ commands.
- **Use Vite+ wrappers for one-off binaries:** Use `vp dlx` instead of package-manager-specific `dlx`/`npx` commands.
- **Import JavaScript modules from `vite-plus`:** Instead of importing from `vite` or `vitest`, all modules should be imported from the project's `vite-plus` dependency. For example, `import { defineConfig } from 'vite-plus';` or `import { expect, test, vi } from 'vite-plus/test';`. You must not install `vitest` to import test utilities.
- **Type-Aware Linting:** There is no need to install `oxlint-tsgolint`, `vp lint --type-aware` works out of the box.

## Review Checklist for Agents

- [ ] Run `vp install` after pulling remote changes and before getting started.
- [ ] Run `vp check` and `vp test` to validate changes.
<!--VITE PLUS END-->

---

# DocVault

The repository contains `web/` (React frontend + Bun server) and `ios/` (native SwiftUI app). Run web tooling from `web/`; root package scripts forward there. Private NAS-synced `data/` stays at the repository root. Do not move or commit it.

Document organization web app for managing tax documents, records, and files across multiple entities.

## CRITICAL — Open Source / Privacy

**DocVault is an open-source, public repository.** It is used by the maintainer against a private NAS containing real tax, financial, medical, and identity records. Personal data MUST NEVER be committed.

Do not commit any of the following into the public repo, regardless of whether it "looks like test data":

- **Real names** (the user's, family members, clients, employers, business partners)
- **Real account numbers / IDs** (bank account last-4, credit card last-4, SimpleFIN IDs, SSN fragments, EINs, routing numbers, loan numbers)
- **Real dollar amounts** tied to the user's household (income, balances, mortgage amounts, specific transaction totals)
- **Real addresses, phone numbers, emails** — none, including the maintainer's
- **Real vendor/payer names** from invoices or 1099s
- **Real health/medical data** (Apple Health exports, diagnoses, dates of visits)

**Where this data may legitimately live:**

- `data/` directory — gitignored (`data/`, `data-backup`)
- Test files (`**/*.test.ts`, `**/*.test.tsx`, `**/*.spec.*`) — gitignored **by default**, with explicit per-file `!` exceptions in `.gitignore` for tests proven to contain only synthetic/generic data (~30 such tests are tracked and run in CI). Personal-data integration tests (e.g. `web/server/analytics/pipeline.integration.test.ts`) stay ignored and run only locally against synced NAS data
- `tax-plan/`, `web/scripts/`, `web/server/parsers/fixtures/` — gitignored
- `.docvault-*.json` files — gitignored as part of `data/`

**When writing code or tests that need realistic fixtures:** fabricate obviously-fake data (`Acme Bank`, `$1,234.56`, `John Doe`). A new test with only fabricated data should be tracked: add a `!path/to/file.test.ts` exception in `.gitignore` with a one-line justification comment (see the existing exception block there for the pattern). If a test must use real data to verify, leave it gitignored — the default `**/*.test.ts` ignore already handles it.

**Before every commit, run `git status` and `git diff --cached`** and visually scan for any of the categories above. If in doubt, move the content to a gitignored location.

**When adding a new file that might contain personal data,** either:

1. Place it under an already-gitignored path, OR
2. Extend `.gitignore` in the same commit.

## Tech Stack

- **Frontend:** Vite + React + TypeScript + Tailwind CSS
- **Backend:** Bun native server (`Bun.serve()`, not Express)
- **Storage:** Local filesystem (data dir, volume-mounted in Docker)
- **Infrastructure:** Docker → GHCR, GitHub Actions CI

## Development

```bash
cd web
vp install
vp run start       # Frontend (5173) + backend (3005) with hot-reload
vp run server      # Backend only
vp run dev         # Frontend only
```

**Do NOT start the dev server** — the user manages it manually.

**Validating changes:** use `bun run check` (typecheck via `tsc -b` + server boot-smoke + lint + format) — it is what CI runs. `vp check` does NOT typecheck `web/server/` (only formats/lints it), so a green `vp check` is not sufficient for backend work. New routes should parse request bodies through `readJsonBody<T>` from `web/server/http.ts` rather than bare `req.json()`.

**NAS data:** Always SSH to NAS (`ssh nas`) and read from `/mnt/user/appdata/docvault/data/` for real data. Local `data/` is a script-synced copy — refresh with `./web/scripts/sync-nas-data.sh` (add `--full` for all documents; required for the gitignored integration tests). Entity dirs must be real directories, not symlinks — the server's symlink-escape hardening refuses symlinked entity paths.

**CRITICAL — NAS file edits:** When modifying JSON files on the NAS, **NEVER pipe output back to the same file being read** (e.g., `cat file | jq ... | cat > file` — this truncates the file to 0 bytes before reading finishes). Always:

1. Read the file into a variable or temp file first
2. Write the modified content to a NEW temp file
3. Move/copy the temp file over the original
4. Or use `node -e` on the NAS to read, modify, and write in one process

Example safe pattern:

```bash
ssh nas 'node -e "const fs=require(\"fs\"); const d=JSON.parse(fs.readFileSync(\"/path/to/file.json\",\"utf8\")); /* modify d */ fs.writeFileSync(\"/path/to/file.json\",JSON.stringify(d,null,2));"'
```

## Important Conventions

**Sidebar navigation:** When adding a new view to the sidebar (`Sidebar.tsx` → `NavButton`), you MUST also:

1. Add the view name to the `NavView` union type in `web/src/contexts/AppContext.tsx`
2. Add the view name to the `validViews` Set in `web/src/contexts/AppContext.tsx`
3. Add the `case 'your-view':` to the view switch in `web/src/components/Layout/Layout.tsx`
4. Add a feature with the same id to `ios/DocVault/Models/NativeCatalog.swift`, list it in `ios/DocVault/Views/WorkspaceView.swift`, and add the id to the feature lists in the iOS tests

Missing any of these causes the sidebar click to silently render the wrong view. This contract is enforced by `web/src/contexts/navigation-wiring.test.ts` (runs in CI) — if it fails, it names the missing entry.

**Time entries have two shapes.** `TimesheetEntry.start`/`.end` are OPTIONAL — duration-first ("quick") entries carry only `durationMinutes` and have no clock position. Never dereference `entry.start` without a guard; use `entryTimeKey()` from `web/server/timesheet-store.ts` when sorting and `isDurationEntry()` when a UI needs to render a span. The shape guard rejects a half-set span (one of start/end without the other), and consumers that genuinely need a clock time — like the Analytics punchcard — must skip untimed entries rather than defaulting them to 00:00. Note `web/server/routes/chat.ts` keeps its own duplicated `TimesheetStoreShape` behind an `as` cast, so the compiler will NOT catch this class of break there; update it by hand.

**Sub-client scoping is a privacy boundary.** A scheduled timesheet report is addressed to one client's billing contact, so `WeeklyReportConfig.clientIds`/`projectIds` filter entries before anything is rendered (empty = every client). Don't "simplify" that filter away, and don't make an entry whose project is missing default into a scoped report. Category resolution order is sub-client → keyword rule → project name, and sub-client must stay first: keyword rules are inferences over prose and a multi-topic entry matches whichever rule is listed first.

**Bank totals go through `rollUpBankAccounts`** (`web/server/bank-rollup.ts`). SimpleFIN returns every account at a linked institution with no account type, including brokerage, retirement, and crypto accounts that the broker and crypto syncs may already value. Never sum SimpleFIN balances directly: the rollup sorts each account into cash, debt, brokerage, or crypto, and leaves out copies of accounts another sync already counts. The financial snapshot, the portfolio history recorder, and `/api/simplefin/balances` (which the Banks and Portfolio pages read) all use it. Value a broker account by the cache's `totalValue`, never a holdings sum: fixed-balance (`overrideValue`) accounts have no holdings. Monthly debt payments likewise come only from `buildDebtPayments` (`web/server/debt-payments.ts`): property mortgages, hand-added debts, and bank-synced loans and cards (a card with no typed minimum gets an estimated one, marked `estimated`). The snapshot's debt service, its DTI, and the Debts page all read that one list.

**Assignments run with nobody watching** (`web/server/assignments/`). An assignment is a brief plus a timer: the scheduler wakes it, it runs one Claude turn through `runClaudeTurn` (`web/server/routes/chat.ts`) with the `unattended` tool policy, and it ends by calling `finish_check_in`, which the server applies within `LIMITS` (`web/server/assignments/types.ts`). Four rules keep that safe:

1. The server is the only writer of `.docvault-assignments.json`, `assignments/<id>.json` and `assignments/<id>.runs.jsonl`. Never let the client save them the way it saves chat threads.
2. Unattended turns can't wait for a confirmation. A tool description or prompt line that asks the user to confirm gets rewritten for those turns, and `chat.unattended.test.ts` fails if a tool description still says "confirm" there.
3. Tool calls go into the run log as they happen; that is how a run interrupted by a restart tells the next one which writes it already made.
4. A refused check-in pauses its assignment instead of backing off. A safeguard refusal arrives as `invalid_request`, and the next check-in would send nearly the same request, so a retry on a timer only adds flagged requests to the owner's account. The runner emails once per pause, and `runner.test.ts` fails if a refusal goes back to retrying.
5. Replying to an assignment email works when `assignmentsReplyDomain` (a Resend receiving domain) is set: each email's Reply-To carries a per-assignment secret token, and a poller (`assignments/inbound-email.ts`) matches replies by that token, requires the owner as sender, and drops auto-generated mail so an out-of-office can't start a run loop. A reply that arrived by email gets its answer emailed back; a UI reply still never emails. The poller's seen ledger is `.docvault-inbound-email.json`.

Assignments run on the Claude backend only, because Codex has no DocVault write tools. Check-ins use `settings.assignmentsModel` when set, else chat's `claudeModel` (`getAssignmentsModel`, `web/server/data.ts`); the setting exists because a model's safeguards can refuse unattended check-ins while chat passes (Opus 5.5, 2026-10-30).

**Every kind of data is a context source** (`web/server/context/`). A source describes one kind of DocVault data once, as `read(request)` plus the data files it reads, so every AI surface sees the same thing instead of keeping its own hand-picked subset. The request carries the window (`since`, optional `until`), who is asking (`daily`, `weekly` or `query`) and `full` (include the standing picture, not only what changed). Readers:

- The Newsstand only assembles: `gatherDigest` reads every source and puts its lines on the desk its `group` maps to (`NEWSSTAND_GROUP_DESKS`, `web/server/daily-news.ts`; `null` means read outside the desks, like weather and the brain). `daily-news.golden.test.ts` records the digest over a fabricated household; a changed line fails it, so update the snapshot only for an intended change and review its diff.
- Chat (Claude and Codex) and assignments read any source through two shared tools, `list_context` and `get_context` (`context/tools.ts`, defined in `chat-tool-definitions.ts`).
- Deep Research reads them only when the owner ticks "Use my DocVault data" on that run (`useOwnerData`): every engine gets a short owner brief (`context/brief.ts`), and the Claude agent engine also gets the two tools.

The snapshot scheduler records every source's `metrics()` once a day under `context-history/`, which is how stores that keep only today's value (debts, account balances) still report dated changes. When a feature stores new data, register a source for it: `context/coverage.test.ts` fails while any data file or folder the server names belongs to no source, unless `context/coverage.ts` exempts it with a reason. Its not-wired list is empty and must stay empty. Bank transactions ride on the same SimpleFIN request as balances (no extra quota) into `.docvault-bank-transactions.json`, which keeps them after SimpleFIN's 90-day window. The SimpleFIN sync is that file's only writer, and it leaves an unreadable ledger untouched rather than starting a new one.

**Research picks are the one model read in the research library** (`web/server/research-picks.ts`). Everything else there is deterministic and free. A picks read sends an entry's text to the Parsing model and bills the owner, so it runs only from `POST /api/research/picks/run`, never on ingest or on a schedule.

1. Nothing the model returns is kept on trust. Each pick copies a few words from the line it cites; `groundPicks` drops a pick whose words are not in the stored text, ties the rest to the line the words are on, and takes the quote from the stored text. Captions misspell names, so a corrected name keeps the captions' spelling in `heard`.
2. Only domains in `PICKS_DOMAINS` are read (today `home`), and an entry's picks are cleared when its text changes.
3. The queue is in memory and ends a run after three failures in a row. A restart drops what was waiting, and those entries are simply still unread.

**A failure while the internet is down belongs to the outage** (`web/server/connectivity.ts`). After a power cut the server can boot hours before the internet returns, and every fetch, alert check and email then failed and turned into failure streaks and "blind" alert emails. So before recording a failure, code asks `internetIsDown()`, and a failure is excused only when two signals agree: its text looks like a network failure (`looksLikeNetworkFailure`: DNS, connect, timeout; a 403 or parse error never does) and a live probe reaches none of the probe endpoints. Probing is lazy: each network-shaped failure triggers a probe (failures that land together share one), only a "down" answer is reused (for a minute; an "up" answer is not, because the line can drop the second after a good probe), and while down the server re-probes every minute. The first probe that gets through closes the outage in `.docvault-connectivity.json` and runs the `onReconnect` listeners. The rule applies in five places, and a new place that records failures should join them:

1. **Custom jobs:** `offlineSince` on the status, no addition to `consecutiveFailures`, re-run on reconnect.
2. **Built-in tasks:** the same, through `executeTrackedRun`.
3. **Alert engine:** a failure report while offline doesn't count toward blind. "Stopped reporting" counts only time after boot and after the last outage, and nothing goes stale while offline.
4. **Sent-mail log:** `offline: true` on the entry.
5. **Newsstand:** an edition that failed offline doesn't count toward `MAX_FAILED_EDITIONS_PER_DAY`.

`DOCVAULT_CONNECTIVITY_PROBES` replaces the probe URLs or turns the check off (`off` means always online); the test run sets it to `off`, so no test probes the real network. The Dropbox task reads the sync script's status file after it runs, because the script exits 0 even when rclone failed.

**Antigravity chat runs Google's own agent, read-only by rule** (`web/server/llm/antigravity*.ts`, `agent-commands.ts`). DocVault starts the official `agy acp` binary and never opens its sign-in file: Google's Antigravity terms allow wrapping the unmodified agent over the Agent Client Protocol and forbid reusing its tokens or using it as a plain model backend, so Antigravity powers chat only, never parsing or other direct model calls. Four things keep it read-only, and a change must keep all four:

1. **Deny rules** that agy enforces itself: `ensureAgySettings` writes them into agy's `settings.json` before every session (file writes, write-capable programs, credentials, agy's own sign-in, system paths) and pins `toolPermission` to `request-review`.
2. **Every shell command asks**, and `checkCommand` approves only a few read-only programs with plain arguments: no pipes, redirects, chains, variables or `..`, and paths only inside the data view or under a non-secret data-folder entry. agy can list folders only through its shell, and its own sandbox needs kernel namespaces that the container lacks.
3. **The agent's environment is built from an allowlist** (`antigravityEnv`), never `process.env`: DocVault's environment holds the master key and other secrets.
4. **The working folder is a view** (`buildAgentDataView`) that leaves out `AGENT_HIDDEN_ENTRIES`.

agy ends a turn the moment a command is refused, with no answer, so `runAntigravityChat` continues the turn (at most three times; the last asks for the answer with no more commands).

**Package installs:** This project uses both pnpm and bun. After adding a dependency with `pnpm add <pkg>`, always run `bun install` to sync `bun.lock`, then commit both `package.json` and `bun.lock`. The Docker build uses `bun install --frozen-lockfile` so an out-of-sync `bun.lock` breaks CI. `pnpm-lock.yaml` is gitignored.

## Architecture

All state lives in `DATA_DIR` (default repository-root `data/`, `/data` in Docker) as `.docvault-*.json` files:

| File                         | Purpose                                                                            |
| ---------------------------- | ---------------------------------------------------------------------------------- |
| `.docvault-config.json`      | Entity definitions (names, types, metadata)                                        |
| `.docvault-settings.json`    | API keys, exchange secrets, sync config                                            |
| `.docvault-parsed.json`      | Cached AI parse results                                                            |
| `.docvault-calendar.json`    | Calendar events (birthdays, recurring tasks)                                       |
| `.docvault-timesheet.json`   | Time tracking (clients, projects w/ sub-clients, entries, invoices, report config) |
| `.docvault-metadata.json`    | Document tags/notes                                                                |
| `.docvault-sync-status.json` | Dropbox sync status (written by NAS cron)                                          |
| `.docvault-email-log.json`   | Sent-mail log: every outbound email attempt, newest 500 (Settings → Email)         |
| `.docvault-inbound-email.json` | Assignment email replies the server already processed (Resend receiving ids)     |
| `.docvault-debt-plan.json`   | Debts → Payoff plan inputs (living expenses, extra payment, growth assumptions)    |
| `.docvault-bank-transactions.json` | Posted bank transactions from SimpleFIN, kept past its 90-day window (sync-owned) |
| `.docvault-connectivity.json` | Internet outages the server saw (start, end), newest 100; an open one means it is still down |
| `context-history/<source>/<year>.json` | Each context source's key numbers, one record per day (debt and account balances) |

Entity types: `tax` (year-based views with income/expenses) or `docs` (flat file listing).

## Key Files

| File                                   | Role                                       |
| -------------------------------------- | ------------------------------------------ |
| `web/server/index.ts`                  | HTTP entry: routing core + scheduler boot  |
| `web/server/routes/*.ts`               | Route modules (one per domain)             |
| `web/server/data.ts`                   | Shared data layer: types, loaders, config  |
| `web/src/contexts/AppContext.tsx`      | Central state (entity, view, year, docs)   |
| `web/src/hooks/useFileSystemServer.ts` | Frontend API client                        |
| `web/src/config.ts`                    | Document types, expense categories         |
| `web/src/utils/filenaming.ts`          | Auto-naming (`{Source}_{Type}_{Date}.ext`) |

## API

All endpoints prefixed `/api/`. Entity-aware. Key routes:

- `GET /entities` — list entities
- `GET /files/:entity/:year` — files for entity/year
- `POST /upload?entity=X&path=Y&filename=Z` — upload
- `POST /parse/:entity/:path` — AI parse single file
- `POST /parse-all/:entity/:year` — batch parse
- `GET /tax-summary/:year` — consolidated tax data
- `POST /backup` / `POST /restore` — encrypted backup/restore
- `GET|PUT /debt-plan` — Payoff plan inputs. PUT is a partial update validated by `applyDebtPlanPatch` (`web/server/debt-plan.ts`); `null` on `passiveIncome`/`investments` means "use the Income page / snapshot total". The projection itself is pure and shared: `planDefaults` reads the financial snapshot JSON (debts, income, retirement and crypto), `buildPlan` adds the saved settings, and `planOutlook` runs `projectDebtPlan` and `fireNumber`. The Debts page and the `payoff-plan` context source both go through those three (the source calls the snapshot route in-process via `financialSnapshotJson`), so AI surfaces report the debt-free date and FIRE number the page shows. `cardsPaidInFull` drops bank-synced cards (`DebtPaymentItem.card`) from the plan only; the Debts list and DTI still count their minimums. `minimumOnly` and a planned loan's `paysOff` name debts by `debtId` (`source:name`), so renaming a debt drops those links. A planned loan opens in its start month, takes over the balances it pays off, and swaps their payments for its own in the monthly budget; `debtFree` and `free` are judged on the finished timeline, since a later loan can undo an earlier "free" month. Retirement accounts (`isRetirementAccount` in `web/server/account-classify.ts`, by name) are their own pot that counts toward freedom only from `retirementFrom`. A crypto asset with a `priceTargets` entry or a `sales` row leaves the plan-rate pot and follows its own price path; a sale pays down its debt after tax in the plan scenario only. From a `stopWorking` month there is no more saving or extra payment, and needs are paid from passive income, then spendable money, then holdings (largest first), then retirement money once `retirementFrom` arrives; the result reports `runsOut` and `lowest` (the least you could still draw on). The page runs that as a separate projection, so its headline dates still assume you keep working. With `birthMonth` set, a stop-working run goes to age 95. `fireNumber` bisects for the spendable investments that would last that run if you stopped this month, with price targets and sales left out.

Timesheet (all under `/api/timesheet`):

- `POST /entries` — log time. Either `start`+`end` (span) or `durationMinutes` (quick entry); sending one half of a span is a 400. Optional `subClientId` must exist on the entry's project.
- `PUT /entries/:id` — same fields; `null` on `start`/`end`/`subClientId` explicitly CLEARS them (that's how an entry converts between the two shapes), `undefined` leaves them alone.
- **Billing lock:** `POST /invoices` links every entry it bills (`invoiceId`). While that invoice exists, the entry is locked — a PUT that would change its project/date/times/hours/rate/billable or un-invoice it is a 409 (description + sub-client stay editable; unchanged values re-sent by the edit modal are fine), and `DELETE /entries/:id` is a 409. `DELETE /invoices/:id` is the only release. This is what keeps an early/partial invoice's hours off the next one; `billingInvoiceOf`/`billedFieldChanges` in `web/server/timesheet-store.ts` define it.
- `PUT /projects/:id` — `subClients` is edited as a WHOLE list; new rows get ids assigned server-side. Removing one still referenced by an entry is a 409 — archive it instead.
- `GET|PUT /weekly-report/config` — schedule, scope, category rules. `lastSentWeek`/`lastSentAt` are server-owned: the PUT re-applies the stored values over whatever the client sends, so a stale form can't reopen an already-sent period. Saving re-arms the scheduler via `armWeeklyReportTimer()`.
- `GET /weekly-report/preview?end=YYYY-MM-DD` — dry run: rows, category totals, CSV, and HTML for any window, without sending.
- `POST /weekly-report/send` — send now; writes the same watermark the scheduler checks.

Assignments (all under `/api/assignments`):

- `GET /` lists them with the global `pausedAll` state; `GET /summary` returns the unread total for the sidebar badge.
- `POST /` creates one from `{ title, brief, cadenceMinutes?, startNow? }`. `startNow` (default true) queues the first check-in in the same write; without it the first check waits one interval.
- `GET|PATCH|DELETE /:id`. PATCH takes `title`, `brief`, `status` (`active`, `paused`, `closed`), `cadenceMinutes` (60 to 10080) and `toolAllowlist` (`null` means every tool). DELETE is a 409 while a run is going.
- `POST /:id/run` and `POST /:id/messages` return 202; the run happens in the background and the page polls.
- `POST /:id/read` clears the unread count; `POST /pause-all` takes `{ paused }`.

## Docker

- Multi-stage: Vite build → `oven/bun:1-slim` runtime
- Single volume mount: data dir → `/data`
- Image: `ghcr.io/vanities/docvault:latest`
- Auto-publishes on push to main (amd64 + arm64)
