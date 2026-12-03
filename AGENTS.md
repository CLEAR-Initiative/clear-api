# Agent Instructions

> **Important**: Read `CLAUDE.md` for full project context, especially the **Database Architecture** section before making any database or Prisma changes.

This project uses **[Exponential](https://www.exponential.im)** for issue tracking (workspace `clear`, product `clear`). Full conventions — ticket types, statuses, triage mapping, feature/PRD flow — live in [`docs/agents/issue-tracker.md`](docs/agents/issue-tracker.md).

The `.beads/` directory is a leftover from the previous tracker (beads / `bd`). It is unmaintained — don't file or update work there.

## Quick Reference

Agents must call the CLI with their own service-account home (`<agent>` is `claude` or `codex`). Without the `HOME=` prefix the call authenticates as James's personal account and every write is misattributed to him.

```bash
HOME=~/.config/agent-homes/<agent> exponential auth whoami                                    # Verify identity before writing
HOME=~/.config/agent-homes/<agent> exponential tickets list --product clear --status READY_TO_PLAN  # Find available work
HOME=~/.config/agent-homes/<agent> exponential tickets get <ticket-cuid>                      # View ticket details
HOME=~/.config/agent-homes/<agent> exponential tickets update --id <ticket-cuid> --status IN_PROGRESS  # Claim work
HOME=~/.config/agent-homes/<agent> exponential tickets update --id <ticket-cuid> --status QA  # Hand off for review
```

`/start-ticket` and `/ship-ticket` bookend work on a ticket.

When mentioning a ticket in chat, commits, PR bodies, or docs, deep-link it: `https://www.exponential.im/w/clear/products/clear/tickets/<number>`, where `<number>` is the ticket's `number` field (not its cuid). Never link to the bare `.../tickets` list page.

## Tool skills (third-party)

Installed in `.agents/skills/` (linked from `.claude/skills/`) and pinned in `skills-lock.json`:

| Skill | Source | Commit | Licence | Use it for |
|---|---|---|---|---|
| `prisma-cli` | [`prisma/skills`](https://github.com/prisma/skills) | `8bc720f` | MIT | Prisma 7 CLI: `generate`, `migrate`, `db`, `validate`, `format` |
| `graphql-schema` | [`apollographql/skills`](https://github.com/apollographql/skills) | `1490046` | MIT | Schema descriptions, nullability, and evolving the schema without breaking clients |

Add or update one with `npx skills@latest add <source>@<name> -y -p`. This keeps `skills-lock.json` correct. Do not copy skill directories by hand, and do not edit the files under `.agents/skills/`: that breaks the hash in the lock file. Write an exception here instead.

**This repo wins.** When a skill disagrees with this file, `CLAUDE.md`, `CONTEXT.md` or an ADR in `docs/adr/`, follow the repo.

House rules for `prisma-cli`:

- **Never run a destructive command without explicit confirmation**: `migrate reset`, `db push --force-reset`, `db push --accept-data-loss`, `db execute` with a `DROP` or `TRUNCATE`. The skill says Prisma blocks these for agents. That check arrived in Prisma 7.9.0; we lock 7.4.2, so nothing blocks them here.
- **Schema changes go through migrations** (`bunx prisma migrate dev --name <desc>`, then `bunx prisma generate`), as `CLAUDE.md` says. Do not use `db push` or `db pull` on a shared database.
- **No `prisma dev`, `prisma init --db` or Prisma Postgres.** Tests that need a database use `bun run test:db` (PostGIS + pgvector).
- **Never point a command at a dev or prod database URL** (`--url`, `--from-url`, `prisma studio`) unless asked.
- The skill links to other Prisma skills (`prisma-orm-setup`, `prisma-compute`, `prisma-postgres-setup`) that are not installed. Ignore those links.

House rules for `graphql-schema`. Its general rules fit (describe every type and field, use `[T!]!` lists, add new arguments as nullable or with a default). Its conventions for IDs, pagination, errors and enums do not match clear-api, and the clients (clear-mvp, clear-pipeline, clear-mcp) depend on ours:

- **IDs:** `id: String!` and `id: String!` arguments. No global base64 IDs, no `Node` interface.
- **Pagination:** `*Page { items totalCount hasMore }` with `*PageInput { limit offset }`, or `first`/`after` with `endCursor` where a type already does that. No Relay connections.
- **Errors:** throw `GraphQLError` with `extensions.code` `BAD_USER_INPUT`, `NOT_FOUND`, `FORBIDDEN` or `CONFLICT`. No union result types.
- **Auth:** Better Auth REST endpoints and the guards in `src/utils/auth-guard.ts`. No login mutations, no `@auth` directive. Query limits come from `src/utils/query-limits.ts`.
- **Never rename or retype an existing field, argument or enum value** (our enums are lowercase, for example `GlobalRole { member admin }`) to match the skill. That breaks clients.

**Not installed:** `apollo-server` from `apollographql/skills`. Its `allowed-tools` pre-approves `npm`, `npx` and `node` shell commands. Its plugin examples send every variable and header to Apollo GraphOS, send variables to the error tracker, and cache responses without the user in the key. It also has auth patterns that conflict with Better Auth. The code in `src/index.ts` and `src/plugins/` is the better guide.

## Landing the Plane (Session Completion)

**When ending a work session**, you MUST complete ALL steps below. Work is NOT complete until `git push` succeeds.

**MANDATORY WORKFLOW:**

1. **File tickets for remaining work** - Create Exponential tickets for anything that needs follow-up
2. **Run quality gates** (if code changed) - Tests, linters, builds
3. **Update ticket status** - Move finished work to `QA`, update in-progress tickets
4. **PUSH TO REMOTE** - This is MANDATORY:
   ```bash
   git pull --rebase
   git push
   git status  # MUST show "up to date with origin"
   ```
5. **Clean up** - Clear stashes, prune remote branches
6. **Verify** - All changes committed AND pushed
7. **Hand off** - Provide context for next session

**CRITICAL RULES:**
- Work is NOT complete until `git push` succeeds
- NEVER stop before pushing - that leaves work stranded locally
- NEVER say "ready to push when you are" - YOU must push
- If push fails, resolve and retry until it succeeds
