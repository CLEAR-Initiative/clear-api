---
status: proposed
date: 2026-12-22
---

# A border coordinate snaps into the country its source declared

ACLED reported an air strike at Adikong, in El Geneina, West Darfur, at
13.4611, 22.2303. ACLED calls it Sudan. OpenStreetMap calls it Sudan. Our own
admin polygons put it **43 metres outside Sudan and inside Chad**.

`createPointLocation` parents each Signal's level-4 point to the smallest
polygon that contains it, and containment is exact: `ST_Contains` has no
tolerance. So the point was filed under Chad, and three things followed from
that one wrong parent:

- `recordUnresolvedPlaceName` refused the write, because the pipeline sent
  `countryCode: "SD"` with a Chad `areaLocationId`. The place name "Adikong"
  never reached the queue a decider reads (ADR-0019).
- Grouping found no admin-2 district and made an isolated Event, instead of
  adding the Signal to the El Geneina Event.
- The Signal's own location ancestry read Chad, so a country-scoped query for
  Sudan did not return it.

Ticket: [clear #2236](https://www.exponential.im/w/clear/products/clear/tickets/2236).
Dagster run `09ad9fe9-089b-40df-985a-c24f34b90a01` on dev, Signal
`cmxxzmejz01es1dof91vg4qr0`.

## Terms

| Term | Meaning |
|---|---|
| Declared country | The admin-0 location the Signal's source says the point is in, sent as `CreateSignalInput.countryLocationId`. |
| Snap | Moving the coordinate to the nearest position just inside the declared country's polygon. |
| Inset | How far inside the boundary a snapped coordinate lands. |

**Decision**: clear-api moves a coordinate into the country the caller
declared, when that coordinate falls outside it by no more than **500
metres**. The coordinate lands **200 metres inside** the polygon. The move
happens before the point's parent is resolved, and the moved coordinate is
what gets stored.

## The rules

- **The test is "the declared country does not contain the coordinate"**, not
  "another country contains it". Neighbouring boundary sets overlap: after the
  snap, Sudan *and* Chad both contain the Adikong coordinate. Asking which
  other country claims the gap answers the wrong question.
- **The coordinate cannot land on the boundary.** `ST_Contains` tests the
  interior, so a coordinate exactly on the line belongs to no polygon and
  parent resolution fails the same way it did before. Hence the inset.
  `ST_ClosestPoint(ST_Buffer(geometry::geography, -200)::geometry, pt)` is the
  same construction `district-town-seed.ts` already uses.
- **500 metres is a judgement about evidence, not about storage.** Thirteen
  Signals on dev sit under a country that is not Sudan, with a point within
  5 km of Sudan. Eleven are Dataminr Signals under South Sudan, between 10.6 m
  and 3.9 km out. One is the ACLED Signal under Chad at 42.9 m. One is a
  Dataminr Signal under Central African Republic at 1.3 km. At 10 m the
  disagreement is boundary noise. At 3.9 km a cross-border event is a real
  possibility, and moving it would invent a fact. 500 m keeps the first group
  and leaves the second alone. Prod holds none of these today.
- **No declared country means no change.** The field is optional, and every
  caller that omits it — including `createManualSignal` — keeps the old
  behaviour exactly.
- **An unusable declared country means no change.** Two cases leave the
  coordinate where it is rather than failing the call. The id is not an
  admin-0 row, or that row has no geometry.
- **The move is recorded.** `createPointLocation` logs the original
  coordinate, the distance moved and the declared country, so a coordinate
  that moved can be told from one that did not.

## What this does not do

- **It does not correct Signals already stored.** The thirteen dev rows above
  keep their current parent until something re-ingests them. Whether that is
  worth a backfill is a separate decision.
- **It does not change the boundary data.** The 43-metre disagreement between
  our polygons, ACLED and OpenStreetMap is still there. This makes the
  disagreement harmless for a point near the line; it does not resolve it.
- **It does not make the pipeline's area lookup right on its own.** The
  pipeline reads the point's parent chain, so it reads the corrected country
  only for Signals created after this ships.

## Cost

A snap runs one extra query per created point. `ST_Buffer` over a country
polygon measured 40 ms on dev. That cost is paid only when the coordinate is
outside the declared country and within 500 m of it. The containment test
gates it, and passing that test is the common path.
