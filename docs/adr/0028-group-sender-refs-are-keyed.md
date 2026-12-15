---
status: proposed
date: 2026-12-15
---

# A group sender ref is keyed, and re-keyed from itself

Live WhatsApp group capture stored `senderRef = sha256(groundSourceId | senderJid)`
with no key, and the export path the same over the display name. The JID is a
phone number. Nothing about the database is secret to someone who has it, so
anyone holding a dump could take a number from an unrelated leak, recompute the
hash and prove that person posted in that group.

The attack is **confirmation**, not reversal: the ref is never turned back into
a number, it is matched against a candidate. The hotline already keyed its
pseudonyms against exactly this.

## Terms

| Term | Meaning |
|---|---|
| Sender ref | A pseudonym stored on a `ground_messages` row, stable per (source, sender). |
| Legacy ref | The pre-#1995 unkeyed ref, `s_` + 12 hex. |
| Legacy body | A legacy ref without its `s_` prefix. |

**Decision**: a group sender ref is `g_` + 12 hex of
`HMAC-SHA256(secret, legacy body)`, where the legacy body is
`sha256(groundSourceId | senderIdentity)` truncated to 12 hex. Confirming a
candidate identity now needs the database **and** the key, which lives in the
environment.

## The HMAC covers the legacy body, not the identity

HMACing the identity directly would be the obvious construction. We cannot use
it, because the sender JID is **never persisted** — it exists only inside the
derivation for the length of one request, and `ground_sources` holds no member
list, so there is nothing to re-derive a ref from.

So the only input the backfill has for an existing row is the stored ref
itself. Keying the legacy body is what makes
`scripts/backfill-sender-refs.ts` possible at all, and it is why the inner
sha256 survives in `deriveSenderRef`. **Changing the composition orphans every
ref it has already produced.**

The alternative was a clean HMAC over the identity with a cut-over date, after
which refs simply change. That is a tidier primitive and loses the property the
ticket asked for: one sender keeps one ref. A sender active on both sides of the
cut-over would hold two refs with nothing able to link them, since the thing
that would link them was never stored.

Truncating to 12 hex before the HMAC loses nothing: a 48-bit value is not
secret, and the HMAC over it is still unforgeable without the key.

## The prefix is the version marker

Before and after the rewrite a ref is `[a-z]_` + 12 hex — the same shape. With
no marker, a second backfill run would key an already-keyed ref and destroy
every linkage **with no way to detect that it happened**.

Changing the prefix from `s_` to `g_` makes the rewrite idempotent by
construction: the backfill selects only `s_` rows, so a second run is a no-op,
and a glance at a row says whether it is keyed. A `sender_ref_version` column
would do the same work and cost a migration. Nothing in either repo branches on
the prefix — clear-mvp's `intakeRef()` strips `/^[a-z]_/` — so changing it is
free.

Hotline refs keep `h_` and are never touched: they were already keyed.

## One secret for both paths

Group refs use `HOTLINE_PSEUDONYM_SECRET`, the hotline's. A second secret would
let either be rotated alone, at the cost of a Vaultwarden item, a `secrets.tf`
entry and a terraform apply. Reusing it needs none of those, because it is
already on dev and prod.

The cost is that **rotating it now unlinks group refs as well as hotline
pseudonyms**. The environment variable's name is also now narrower than its job;
renaming it would mean the infra change that reusing it avoids.

## Ingestion fails closed

`/api/ground/ingest` and `/api/ground/upload` answer 503 when the secret is
absent, as the hotline webhook already did. A path that fell back to an unkeyed
ref would quietly reintroduce the thing this record exists to remove, and the
row it wrote would be indistinguishable from a keyed one after the prefix
change.

The variable stays optional in `src/utils/env.ts` so a local server still boots.

## What this does not fix

The display name is dropped with this change (`ground_messages.sender_name`),
which is irreversible. For export-uploaded rows the name is still in the
`_chat.txt` the uploader holds; for live-captured rows it never existed
elsewhere.

**Re-keying does not reach a backup.** A pre-migration Postgres dump still holds
the unkeyed refs, so until those dumps rotate out, a leaked phone number can be
confirmed against them whatever the live table says. Closing the exposure fully
means waiting out `pg-backup.sh` retention, not merging this.

Promotion already scrubs the ref, keyed or not: it is still identity-shaped.
