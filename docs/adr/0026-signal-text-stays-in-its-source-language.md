---
status: proposed
date: 2026-11-29
---

# A Signal's text stays in its Source Language

Some Signals arrive in Arabic, and operators read English. clear-api stores an
English **Signal Translation** beside the Signal. It does not put the English
in `title` or `description`: those two fields hold the original text for every
reader, in every language.

Feature: [Exponential "Signal translation"](https://www.exponential.im/w/clear/products/clear/features/cmwtpgnyi000ijv08i9w0x62e).
Decisions: D-0268, D-0269, D-0274.

## Terms

| Term | Meaning |
|---|---|
| Source Language | The language a Signal was written in. |
| Signal Translation | The English rendering of a Signal whose Source Language is not English. |
| Overlay | A field that returns a different language for each reader. An Event's `title` is an overlay. |

**Decision**: `Signal.title` and `Signal.description` are never an overlay.
`Signal.language` gives the Source Language. `Signal.translation` gives the
Signal Translation, and is null until one exists. A reader that wants English
asks for `translation`.

## Why

- **Pipeline steps need the original.** Location matches the place name as
  written in the post against the gazetteer's Arabic names. The Event title
  rewrite copies those spellings. The pipeline reads Signal text from this API
  as an English reader, in many queries.
- **An overlay fails without an error.** With an overlay, each of those
  queries must change to a second pair of "original" fields. One missed query
  makes location read English, and nothing reports it.
- **The app shows both texts.** It shows the translation with a control to
  show the original, so it needs both in one read.

## Considered options

- **Overlay, as Events do.** Rejected for the reasons above. The cost of the
  decision is that Signals and Events now differ: an Event's `title` changes
  with the reader's language and a Signal's `title` does not.
- **Translate first and store English as the Signal text.** Rejected: it
  loses the original spelling that location depends on.

## Consequences

- A Signal Translation is for people. No pipeline step reads it.
- The Signal Translation lives only in clear-api's translation store, keyed by
  Signal id. It is not written to the data lake. Signal ids stay the same when
  the lake is rebuilt (ADR-0023), so the translations stay attached.
- clear-api adds a Signal to the translation queue when it stores the Signal.
  The drain does not.
- A revision that changes a Signal's `title` or `description` adds the Signal
  to the queue again. `translation` returns a Signal Translation only when its
  stored `sourceHashes` match the Signal's current text, and null otherwise.
  The queue keeps work for the current text until a translation of that text
  is stored: a translation of earlier text does not clear it.
- Do not "fix" `Signal.title` to follow the reader's language. Change this ADR
  first.
