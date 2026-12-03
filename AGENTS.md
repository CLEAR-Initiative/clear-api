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

Add or update one with `npx skills@latest add <source>@<name> -y -p`. This keeps `skills-lock.json` correct. Do not copy skill directories by hand, and do not edit the files under `.agents/skills/`: that breaks the hash in the lock file. Write an exception here instead.

**This repo wins.** When a skill disagrees with this file, `CLAUDE.md`, `CONTEXT.md` or an ADR in `docs/adr/`, follow the repo.

House rules for `prisma-cli`:

- **Never run a destructive command without explicit confirmation**: `migrate reset`, `db push --force-reset`, `db push --accept-data-loss`, `db execute` with a `DROP` or `TRUNCATE`. The skill says Prisma blocks these for agents. That check arrived in Prisma 7.9.0; we lock 7.4.2, so nothing blocks them here.
- **Schema changes go through migrations** (`bunx prisma migrate dev --name <desc>`, then `bunx prisma generate`), as `CLAUDE.md` says. Do not use `db push` or `db pull` on a shared database.
- **No `prisma dev`, `prisma init --db` or Prisma Postgres.** Tests that need a database use `bun run test:db` (PostGIS + pgvector).
- **Never point a command at a dev or prod database URL** (`--url`, `--from-url`, `prisma studio`) unless asked.
- The skill links to other Prisma skills (`prisma-orm-setup`, `prisma-compute`, `prisma-postgres-setup`) that are not installed. Ignore those links.
- **A failed `migrate deploy`:** use `migrate resolve --applied` only when every change in the migration is already in the database. Otherwise undo any partial change, run `migrate resolve --rolled-back`, fix the migration, and deploy again. The skill's recipe always says `--applied`, which skips the missing statements.

The upstream licence (MIT) is in `.agents/licenses/prisma-skills.LICENSE`. It is kept outside the skill directory so the hash in `skills-lock.json` stays correct.

**Not installed**, both from `apollographql/skills` (commit `1490046`):

- `apollo-server` and `graphql-schema` both have `allowed-tools: Bash(npm:*) Bash(npx:*)` in their front matter. That lets an agent run package installs without a permission prompt, in a Bun repo. Do not install either while that line is there.
- `apollo-server` also has plugin examples that send every variable and header to Apollo GraphOS, send variables to the error tracker, and cache responses without the user in the key. Its auth patterns conflict with Better Auth. `src/index.ts` and `src/plugins/` are the better guide.
- `graphql-schema` also pushes conventions that clear-api does not use. If it is installed later, these clear-api conventions win, because clear-mvp, clear-pipeline and clear-mcp depend on them:
  - **IDs:** `id: String!`. No global base64 IDs, no `Node` interface.
  - **Pagination:** `*Page { items totalCount hasMore }` with `*PageInput { limit offset }`, or `first`/`after` with `endCursor` where a type already does that. No Relay connections.
  - **Errors:** throw `GraphQLError` with `extensions.code` `BAD_USER_INPUT`, `NOT_FOUND`, `FORBIDDEN` or `CONFLICT`. No union result types.
  - **Never rename or retype an existing field, argument or enum value.** Our enums are lowercase, for example `GlobalRole { member admin }`.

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
