---
status: proposed
date: 2026-12-08
---

# An API key's scopes narrow its owner's role

An API key today carries the full role of the user who owns it. A key on an
`admin` account can run every admin mutation. We want to give an agent a key
that reads user feedback, and no more. This record adds **scopes** to API
keys.

## Terms

| Term | Meaning |
|---|---|
| Scope | A string on an API key that names one thing the key may do. |
| Full key | A key with the scope `full`. It behaves as keys do today. |
| Read-only key | A key with the scope `read` and not `full`. |
| Resource scope | A scope of the form `resource:action`, such as `feedback:read`. |

**Decision**: an API key has a list of scopes. What a key may do is what its
owner's role allows **and** what its scopes allow. A scope can remove power. A
scope can never add power.

- `api_keys.scopes` is a string array. Every existing key gets `["full"]`, so
  no existing caller changes.
- A key without `full` is refused on every GraphQL mutation and on every REST
  write route. For GraphQL the refusal is one wrapper around every `Mutation`
  field (`src/resolvers/index.ts`), not one check in each resolver. It runs
  before the resolver, so a read-only key learns nothing about the target.
- A read that holds data of other users needs a resource scope **and** the
  role. The first one is `feedback:read`: the `feedbacks` list query needs
  the `admin` role and, for a key, `feedback:read` or `full`.
- A session (a person in the app) has no scopes. Scopes apply to keys only.
- Any user may create a key with fewer scopes than `full`. A key without
  `full` must hold `read`. A resource scope that needs the `admin` role can be
  put only on a key of an `admin` account.
- Agents get their key from a dedicated service account, not from a person's
  account.

Scope names use `resource:action`. `read` and `full` are the two names without
a resource.

## Why

- **An agent's key sits in a config file.** A prompt-injected agent can use
  whatever its key allows. A read-only key cannot delete or change anything.
- **Roles stay the one ceiling.** A reader asks one question to know the most
  a key can do: what is the owner's role? Scopes only make the answer smaller.
- **Existing keys keep working.** The pipeline drain still calls with an
  `admin` key (#430, Phase D). The `full` default leaves it alone.
- **One place to check.** `resolveRequestAuth` is the single path for a key on
  GraphQL and on the REST routes, and it returns the key's scopes. One wrapper
  refuses mutations. A new mutation is covered without any work. A new REST
  write route must call `keyCanWrite` itself; there are five today.
- **We can add finer scopes later with no migration.** The column is a list of
  strings.

## What we did not choose

- **Give the agent an `admin` key.** Simple, but it leaves full admin write
  power in a config file on a laptop.
- **A separate admin MCP server.** It would still need a key, and that key
  would still carry the full role.
- **Scopes that add power** (a `member` key that can read all feedback). Two
  ceilings, role and scope, are harder to reason about than one.
- **A new role for each need**, as `worker` was (ADR-0010). A role fits a
  service with its own write surface. It does not fit "this one key of this
  account should do less".
- **Per-resource scopes for everything now.** That needs a check in each
  resolver group. We add them one at a time, when a real case needs one.

## Consequences

- A key that needs data only an admin sees must belong to an `admin` account
  or to a service account with that role.
- A read-only key on an `admin` account can read everything an admin can read,
  apart from reads that need a resource scope. Private user fields are in that
  set today. A later resource scope can close this.
- `isPipelineCaller` treats every API key as the pipeline until #430 Phase D
  is done. A read-only key cannot write, so it cannot be recorded as a
  pipeline decision.
- `tests/schema/read-only-key-write-scope.test.ts` walks every mutation as a
  read-only key of an `admin` and fails if one is not refused before it reads
  the caller or the database.
- The mutations that need no login (`verifyEmail`, `requestPasswordReset`,
  `resetPassword`, `acceptInvite`) also refuse a read-only key. A caller who
  sends such a key has chosen to be read-only.
- `rotateDevUserApiKey` gives the new key the scopes of the newest key it
  replaces, so a rotation never widens a key.
- The API-only developer rule (`signalScope`) is not changed. It limits which
  Signals a user reads. Scopes limit what one key does.
