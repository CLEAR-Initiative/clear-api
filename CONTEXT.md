# CLEAR API

GraphQL API and developer-facing surfaces for CLEAR — humanitarian signals, events, alerts, and crises.

## Language

### Developer surfaces

**Developer Portal**:
The app at `/portal` where a **Developer** reads Getting Started / API Reference publicly, and manages API keys, auth guidance, and account access when signed in.
_Avoid_: dashboard, console (unless referring to browser console)

**Welcome page**:
The **Developer Portal** page at `/portal/welcome` where a newly signed-up **Developer** lands while pending approval: what happens next, plus a **Developer profile** form. Every signed-in **Developer** can return to it from the Welcome nav item.
_Avoid_: waiting page, pending screen, onboarding wizard

**Developer profile**:
What a **Developer** tells us on the **Welcome page**: affiliation, links, and the kind of contribution they'd like to make. Shown to admins on pending sign-ups; the first submission is emailed to the maintainers.
_Avoid_: user profile (the **Account** owns name and email)

**Scope**:
A string on an API key that names one thing the key may do. What a key may do is what its owner's role allows **and** what its scopes allow: a Scope removes power and never adds it. A session has no Scopes. `full` and `read` have no resource; a **Resource scope** has the form `resource:action` (`feedback:read`). A Resource scope that needs the `admin` role can sit only on a key of an `admin` account. See ADR-0027.
_Avoid_: permission, grant (a grant opens a data source to an **API-only** user; it is not a Scope)

**Full key**:
An API key with the Scope `full`: the whole of its owner's role, as every key was before Scopes. The default for a new key, and what every key created before ADR-0027 holds.

**Read-only key**:
An API key without `full`. It holds `read`, and may hold Resource scopes. Every mutation and every REST write route refuses it with `FORBIDDEN` (`subCode: READ_ONLY_KEY`) before the resolver runs. The key for an agent or a dashboard.

**API Docs**:
The documentation surface at `/docs` — public to read, visually aligned with the **Developer Portal**.
_Avoid_: documentation site, docs app (as a separate product)

**Portal Shell**:
The shared left-sidebar chrome used across the **Developer Portal** and **API Docs** (brand, primary nav, optional user footer).
_Avoid_: layout wrapper, app frame

**On This Page**:
The right-side in-page table of contents on **API Docs**. It lists every major section and subsection (including each schema type), expands the subsection list for the section currently in view, highlights the exact heading being read, and smooth-scrolls on click.
_Avoid_: secondary sidebar, docs left nav, TOC (in product copy — OK in code)

**Types scroller** *(nice-to-have)*:
A fade-masked vertical strip inside **On This Page** under Types that scrolls through many type links without growing the whole rail endlessly.
_Avoid_: infinite scroll (wrong metaphor)

**Sandbox**:
The interactive GraphQL explorer at `/graphql` (Apollo Sandbox). Linked from **Portal Shell** Resources (after **API Docs**) and from in-content CTAs; opens in a new tab.
_Avoid_: playground, GraphiQL (unless referring to the underlying tool)

**Mobile nav drawer**:
On narrow viewports, the **Portal Shell** primary nav is hidden by default and opens as a full-height overlay over page content (hamburger to open; outside tap or nav link to close). Content stays full width underneath.
_Avoid_: collapsed sidebar (desktop-only metaphor), full-width stacked sidebar

**On This Page sheet**:
On narrow viewports, **On This Page** is not a persistent side rail; a secondary control opens it as a sheet/drawer with the same section tree, highlight, and jump behavior.
_Avoid_: always-visible mobile TOC, top-of-page TOC block

**Developer**:
A person using the **Developer Portal** or **API Docs** to integrate with the API.
_Avoid_: user (when the actor is specifically this audience); prefer **Account** for the auth identity

**Account**:
The authenticated identity (email, role, session) shown in the **Portal Shell** footer when signed in (desktop always; on phones inside the **Mobile nav drawer**).
_Avoid_: user profile (unless talking about profile data)

### Signal ingestion

**Signal**:
A raw input from an external source — the first tier of the domain model (Signals → Events → Alerts → Crises). Stored with its raw payload and deduplicated per source by external id.
_Avoid_: post, item, record (as the tier name)

**Data Source**:
The origin a Signal is attributed to. May be a *platform* polled by CLEAR's own pipelines (`dataminr`, `acled`) or a curated **Push Feed**.
_Avoid_: provider, channel

**Push Feed**:
A Data Source whose content is *pushed to* CLEAR by an external poller, scoped to a topic/watchlist rather than a whole platform — e.g. `sudan-war-x` (Sudan-war X watchlist). Each feed is its own Data Source row; the feed relation is how its Signals are tagged and filtered.
_Avoid_: webhook source (mechanism, not concept), platform source

**X Post Signal**:
A Signal whose raw input is a single X (Twitter) post from a **Push Feed**. Ungraded reliability by design — never treated as verified reporting.
_Avoid_: tweet signal (in product copy)

**Source Language**:
The language a Signal was written in. A Signal's own text always stays in its Source Language, for every reader.
_Avoid_: original language, locale (a locale is a reader's language)

**Signal Translation**:
The English rendering of a Signal whose **Source Language** is not English. It sits beside the Signal's own text and never replaces it. It is for people; no pipeline step reads it.
_Avoid_: translated signal, English signal

**Severity**:
A 1-5 magnitude on a Signal or Event. **Nullable** — `null` means *unknown* (the source supplied none), which is NOT the scale floor and must never be defaulted to one (no `?? 1`). Treatment of a null severity: severity range filters **include** it (unknown isn't "below the floor"); alert matching treats it as `ALL_SEVERITIES_FLOOR` **for matching only** — reaching subscribers who asked for every severity, not those who raised their minimum (`src/utils/alert-severity.ts`); it sorts **last**. See clear-pipeline ADR-0010 `docs/adr/0010-unknown-values-stay-null.md` (unknown values stay null).
_Avoid_: defaulting null to 1 or 3, treating unknown as low

**Relevance**:
A 0-1 score on a Signal: how likely it reports a real humanitarian event, as the pipeline's classifier (Jev, `1 - P("none")`) scored it when the drain processed the Signal. Signals below the pipeline's grouping threshold (`RELEVANCE_THRESHOLD`, 0.2 as deployed on dev and prod; 0.3 is the code default when it is unset) are not grouped into Events, so never alerted; they keep their relevance all the same. **Nullable** — `null` means *not classified* (Signals processed before it was recorded, or never processed), never 0. Written only by `markSignalsProcessed(items:)`, under the same revision check as the mark. Every Data Source goes through the same Jev step, so a source with its own classifier (INSO) still stores Jev's value, the one that decided grouping. Answers « does this Signal help a response decision? » per Signal and, rolled up, per Data Source.
_Avoid_: confidence (Jev's per-type score), priority, usefulness (a later score built on it)

**Time to detection** (TTD):
How soon after an Event's real-world onset CLEAR received its first **ingested Signal** for it, in whole UTC days (same day = 0, next day = 1). Counted only when the Event has an onset, its first ingested Signal has a time of day, and that Signal is on or after the onset day; every other Event in range is excluded as `NO_INGESTED_SIGNAL`, `NO_ONSET`, `DATE_ONLY_FIRST_SIGNAL` or `BEFORE_ONSET`. An ingested Signal is one a pipeline brought in: not an accepted web case (`submittedById`), not filed by hand (`rawData.manual`), not retracted, not dummy. Served as counts by the admin-only `detectionMetrics` query; clear-mvp's `/metrics` page only formats it. See ADR-0011.
_Avoid_: latency, lag, response time; computing it anywhere but clear-api

**Primary location**:
The one location a Signal is placed at: its general location (`location_id`), or for displacement its origin, else its destination. Grouping, location precision and Location challenges read it.
_Avoid_: main pin, first site

**Other site**:
A place a Signal's text names besides its **Primary location**, stored in `signal_sites` (kind `NAMED_SITE`) by the pipeline with `setSignalOtherSites`, read as `Signal.otherSites`. A map shows a marker for each. No service that groups or measures reads it. See ADR-0025 (`docs/adr/0025-other-sites-of-a-signal.md`).
_Avoid_: secondary location, extra location, impact site (the role of a site is a later decision, #1657)

**Location precision**:
How finely CLEAR placed the **ingested Signals** it located in a period: each counts once under the level of its location (none, country, state, district, or point: a level-4 landmark or coordinate point), per source and ISO week of the instant it was located. The level and the instant come from the Signal's **Live Outcome**, not from the live Signal, so a replay does not change the history. **District or finer** (district + point) is the headline share, because grouping keys on district. The location is the Signal's general location, or for displacement its origin, else its destination; a person's correction writes no Outcome, so a corrected Signal is read at the location the pipeline gave it. Location challenges filed in the period are reported by status, and by origin (a person, or the pipeline), as a correctness proxy. Served as counts by the admin-only `locationPrecisionMetrics` query; clear-mvp's `/metrics` page only formats it. See ADR-0012 and ADR-0020.

**Location Outcome**:
One row that records where one pipeline run placed one Signal: the instant, the location (or none), its level, the run kind and the pipeline version. The **Outcome log** (`signal_location_outcomes`) is append-only. `createSignal` writes the Outcome a Signal arrives with; `markSignalsProcessed` writes the Outcome of each run that finishes it. A **Live run** processes a Signal for the first time; a **Replay run** re-processes a Signal that a run already finished. The **Live Outcome** of a Signal is the last Outcome a Live run wrote for it. The **replay series** of a Replay run counts each Signal the run re-processed at the run's result, in the bucket of its Live Outcome, so it can be drawn beside the history series (`metricSeries` with `replayRunId`; `locationReplayRuns` lists the runs). See ADR-0020.
_Avoid_: location history, location version, snapshot; updating or deleting an Outcome

**Metric granularity**:
The bucket a metric series is read in: `DAY` (UTC calendar day), `WEEK` (ISO week from Monday 00:00 UTC, the default) or `MONTH` (UTC calendar month). A series has one zero-filled row per bucket the range touches, labelled `2026-10-29`, `2026-W44` or `2026-10`, with a bucket the range only partly covers marked `isPartial`. The instant that buckets a row is the metric's own (first ingested Signal for time to detection, located-at for location precision). `weekly` remains the `WEEK` case. See ADR-0014.

**Time to alert**:
How soon after an Event's real-world onset CLEAR raised its Alert, in whole UTC days (same day = 0, next day = 1), one hop past time to detection. An Alert is measured when its Event has a day-precise onset on or before the day the Alert was raised; otherwise it is excluded as `NO_ONSET`, `COARSE_ONSET` or `BEFORE_ONSET`. Every Alert status counts by its `createdAt`: an Alert archived later was still raised, and one created already archived (a suppressed stale Event) is a late Alert; an Alert whose `createdAt` was backfilled when the column was added (May 2026) is excluded as `BACKFILLED_TIMESTAMP`. Served as the registry shares `ALERTED_BY_NEXT_DAY` and `ALERTED_SAME_DAY`. See ADR-0017.
_Avoid_: publish time (nothing records one); counting published Alerts only

**Source health**:
Whether each data feed CLEAR expects is still delivering: on each UTC day a source is **on schedule** when it delivered an ingested Signal (by `collectedAt`) within the last N days, N being its cadence, so a daily feed must deliver that very day; the measure is on-schedule days over days that have ended, per source or added up as source-days. The expected feeds and cadences are the `EXPECTED_CADENCE_DAYS` list (the pipeline's polled feeds: daily, weekly, fortnightly); sources outside it (organisation rows, manual channels, event-driven feeds, feeds with no live poller) are not measured, and the location filter does not apply (`locationScoped: false`). Served as the registry share `SOURCES_ON_SCHEDULE`. See ADR-0017.
_Avoid_: uptime, availability (a feed that is up but silent is off schedule)

**Grouping proxies**:
Two shares that stand in for event grouping accuracy until analysts record splits and merges: **Signals grouped**, the share of ingested Signals whose Event holds at least one other ingested Signal (by the Signal's `publishedAt` and source; a Signal in two Events counts once), and **Events with one Signal**, the share of Events holding exactly one ingested Signal (by the Event's first ingested Signal and its source). The location filter keeps Signals by their current location and Events by any of their places. Neither is a judgement: high grouping can be good merging or over-merging, and the newest buckets read before grouping has caught up. Both read the `LIVE` rows of the **grouping log**, not the live Links, so a re-grouping replay does not change a past bucket. Served as the registry shares `SIGNALS_GROUPED` and `EVENTS_WITH_ONE_SIGNAL`. See ADR-0018 and ADR-0021.
_Avoid_: calling either "accuracy"; computing them anywhere but clear-api

**Grouping log**:
The append-only table `signal_grouping_log`. One row records one **Link** (a Signal is a member of an Event) that a pipeline run made: the Signal, the Event, the instant, the run kind (`LIVE` or `REPLAY`), the pipeline version and the run id. `createEvent` and `updateEvent` (with `signalIds`) write the row in the same transaction as the Link, for a call with an API key only: a Link that a person makes writes no row. A Signal is **grouped** in the history series when the Event of its `LIVE` row has a `LIVE` row for another ingested Signal, or a row of any run kind for another ingested Signal that is not later than its own `LIVE` row. The other Signal is checked when the series is read, so a retracted companion gives no company. See ADR-0021.
_Avoid_: reading `signal_to_events` for a history series; a stored "grouped" flag on a row

**Event facts log**:
The append-only table `event_facts_log`. One row records the facts that one pipeline run gave one Event: the onset and its accuracy, the first Signal date, and the three places with the district of each, plus the run kind, the pipeline version and the run id. `createEvent`, `updateEvent` and `setEventAggregates` write the row in the same transaction, for a call with an API key only: a person's edit writes no row. A run writes no second row for an Event when the facts did not change. A `LIVE` row holds what Live runs gave the Event: a fact that the call did not set keeps the value of the last `LIVE` row, so a fact that a replay or a person wrote never enters a `LIVE` row. A `REPLAY` row holds the Event as the replay left it. The history series read the last `LIVE` row of an Event. See ADR-0021.
_Avoid_: reading `events.started_at` for a history series

**As delivered** and **Same ruler**:
The two views of time to detection and time to alert. **As delivered** is every value as the Live run gave it at the time: the onset on the Alert (`onset_at_raise`), or the last onset a Live run gave the Event. It is the history series and the default, and no replay moves it. **Same ruler** measures the same instants against the onset the Event has today (`metricSeries` with `onsetBasis: CURRENT`); past buckets move when the onset changes. Both are for platform admins only. See ADR-0021, decision 4.
_Avoid_: one view without its name on a chart or a link

**Rules for a replay**:
A replay never deletes an Alert, a Signal or an Event. It sends `runKind: REPLAY` on every write, so it adds `REPLAY` rows to the logs and changes no `LIVE` row. An Event that a Replay run created (`events.created_by_run_kind`) and an Alert that a Replay run raised (`alerts.raised_by_run_kind`) are in no history series. After a replay, every As delivered series is the same as before it. See ADR-0021 (decisions 5 and 6) and ADR-0022.

**Detection recall proxy**:
Of the events a reference dataset recorded, the share CLEAR raised an Alert for from its other feeds. ACLED is the reference: each ACLED Signal is one ACLED event, dated by `publishedAt` (the event date) and placed under a district; it counts as **alerted nearby** when its district held a CLEAR Alert whose Event is dated within three UTC days either side (by a day-precise onset, else its first Signal), is in the district through any of its places, and holds an ingested Signal from a source other than ACLED. An ACLED event with no district counts as not alerted; the newest week reads low until Alerts and ACLED's weekly release catch up. Served as the registry share `ACLED_EVENTS_ALERTED`. See ADR-0018.
_Avoid_: recall without "proxy" (ACLED records conflict events, not every crisis); counting Alerts that only ACLED drove

**Metric registry**:
The list of metrics the admin `/metrics` page can plot over time, one entry per `MetricKey` (`DETECTED_BY_NEXT_DAY`, `DETECTED_SAME_DAY`, `ALERTED_BY_NEXT_DAY`, `ALERTED_SAME_DAY`, `DISTRICT_OR_FINER`, `SIGNALS_GROUPED`, `EVENTS_WITH_ONE_SIGNAL`, `ACLED_EVENTS_ALERTED`, `SOURCES_ON_SCHEDULE`, `EVENTS_ESCALATED`, the last an interim usefulness proxy: the share of Events a user escalated), each with its name, Notion dimension, unit, method text, time basis and whether it can be grouped by source. `metricDefinitions` lists it; `metricSeries` reads any entry as a share per bucket (numerator and denominator) by day, ISO week or calendar month, optionally grouped. The registry defines nothing: every entry reads from the service that owns the metric, so the generic series equals the metric's own query. See ADR-0015, ADR-0017 and ADR-0018.

**Metric annotation**:
A change that should move a metric (a deploy, a data import, a prompt version), stored as a row with an instant, a label, the `MetricKey` values it bears on, and an optional description and link; drawn as a marker on the `/metrics` charts in the bucket holding its instant. Rows are per environment, admin only, and every write is activity-logged. `metricAnnotations` lists them; `createMetricAnnotation` and `deleteMetricAnnotation` write them. See ADR-0016.
_Avoid_: geocoding accuracy (precision is how fine, not whether right); computing it anywhere but clear-api

**Unresolved place name**:
A place name, as written in a Signal, that geocoding could not place inside the Signal's area (the location the pipeline chose for it). The pipeline records each miss with `recordUnresolvedPlaceName`. One row per country, normalised spelling (`normalizeGazetteerName`) and state (the row also keeps its country as a location id, so a row with no state still falls inside a team's area); each Signal that names it is a link with its own spelling, area, time and reason (`no_match`, or `outside_area` when a candidate exists outside the area). Statuses: `open`, `resolved`, `not_a_place` (a stop-list: later misses only add to the count) and `ambiguous`. Deciders read the queue with `unresolvedPlaceNames`: platform admins all rows, team admins the rows inside their team's area. See ADR-0019.
_Avoid_: failed geocode, unknown location (the Signal still has a location: its state or country)

**Place alias**:
A spelling that CLEAR maps to a CLEAR `locations` row: a district, a state or a level-4 landmark. CLEAR owns it, in `place_aliases`, with no foreign key to the GeoNames tables, so a GeoNames re-import never touches it. Its source is `review` (a decider resolved an unresolved place name), `seed` (a loaded list) or `manual`. Two lists are seeded for Sudan: the Arabic names of states and districts (#1417), and the towns of districts whose town GeoNames lacks or spells differently (#1709, `scripts/seed-sudan-district-town-aliases.ts`): each town is a level-4 location with `point_type = 'seed'` and its spellings are aliases scoped to its state. `resolveGazetteerLocation` checks aliases before GeoNames and answers with `source: ALIAS` and the `locationId`. Resolving a queue row (`resolveUnresolvedPlaceName`) writes the alias, a second alias for the row's Arabic spelling, and moves the waiting Signals: those whose current location holds the alias location and that no person corrected. See ADR-0019.
_Avoid_: synonym (in code and API names), GeoNames alternate name (that is GeoNames' own data)

**Place research**:
The work of one **Task** of kind `place_name.locate.web`: find where an **unresolved place name** is. A decider requests it for one row of the queue (`requestPlaceNameResearch`). A **Worker** researches the name and completes the Task with a **place proposal**. One row has at most one open Task. The Worker never resolves a name. See ADR-0010 and ADR-0019.
_Avoid_: geocoding (that is the pipeline's step), enrichment (that is for an Event)

**Automatic place research**:
**Place research** that clear-api requests with no person asking, for an open row of the queue with `PLACE_RESEARCH_AUTO_MIN_SIGNALS` Signals or more (no value: off). The Task has the origin `rule` and no requester. At most `PLACE_RESEARCH_AUTO_DAILY_CAP` such Tasks are created per UTC day; rows over the cap wait, the row with the most Signals first. The rule asks once per row. It runs at the start of `claimTasks` for the kind: there is no scheduler. A row that a decider closes (`resolved`, `not_a_place`) cancels its open Task.
_Avoid_: auto-resolve (a person always decides), scheduled research

**Place proposal**:
The typed result of one **place research** Task: a row in `place_name_proposals`. Its outcome is `found`, `not_found` or `not_a_place`. A `found` proposal has a point inside the row's country, the name found, a confidence, a reason and one or more sources (URL and quote). The newest proposal of a row is the one deciders read (`UnresolvedPlaceName.research`). A decider uses it through `resolveUnresolvedPlaceName` with a `POINT` answer and the `proposalId`; the proposal then records the decider and the time.
_Avoid_: suggestion (a gazetteer suggestion is computed on each call and is never stored), CaseProposal (that is a past incident for an Event)

**Alias scope**:
The area where a place alias applies: one state by default, or the whole country (a null scope, used for facilities). The same spelling can have one alias per scope. A team admin adds, changes and deletes the aliases scoped inside their team's area; a country-wide alias needs a platform admin. Every decider reads the whole list (`placeAliases`).

### Agent conversations

**Conversation**:
The stored record of one exchange between a user and the **CLEAR Agent** — what the user
asked, what the Agent answered, and what it drew on to answer (tools run, Source documents
cited). Owned by that user.
_Avoid_: chat, session (that is auth), thread (clear-mvp's on-screen view of a Conversation)

**Turn**:
One Answer the **CLEAR Agent** gave in a **Conversation**, with the usage clear-mvp recorded for
it (model, tokens, cost, latency). The unit of the Agent's budget and of `agentMetrics`
(ADR-0013): a turn belongs to the day and week its usage was recorded in.
_Avoid_: request (one turn makes several model requests), message (a turn is the Answer plus its
usage, not any one stored message), step (one model call inside a turn)

### Estimates

**Estimate**:
A figure for one metric on an Event, named and defined by the CLEAR Domain Ontology (v0.3.0):
its value and optional bounds, how it was arrived at (**method**), whether it counts need caused
by the Event, need that existed before it, or both (**attribution**), the date it describes
(valid time) and when it was made (transaction time). The metric is one of the ontology's seven
(`people_affected`, `people_displaced_new`, `people_displaced_cumulative`, `people_in_need`,
`people_targeted`, `people_reached`, `households_affected`).
_Avoid_: figure (in code), population number, casualty count, datapoint (that is a report figure)

### Tasks and Workers

**Task**:
One unit of work of a named kind, about one subject such as an Event, waiting for or held by a
**Worker**. **Event enrichment** is the first kind of work; **place research** is the second,
and its subject is a row of the unresolved place-name queue.
_Avoid_: job, ticket, queue item, request (that is the act of asking)

**Worker**:
Anything that claims a **Task** and completes it: code CLEAR owns, a scheduled Claude Code
routine, a third-party agent, or a person. A Worker is whatever calls the four Task mutations
over GraphQL; the Dagster drain is one Worker among these, not the queue (ADR-0010). The
**CLEAR Agent** is never a Worker. A Worker doing web research plays what the CLEAR Domain
Ontology calls a web agent.
_Avoid_: agent, bot, enricher, consumer

**Request enrichment**:
The act of asking for an **Event enrichment** on an Event. Independent of escalation: an Event
may have either, both or neither.
_Avoid_: escalate to enrichment, flag for enrichment, send to queue

**Event enrichment**:
An analytical add-on to an Event, produced by a **Worker**, stored beside the Event and labelled
by its kind. A sibling of Signal enrichment (the pipeline's geo and classification step) and
Crisis enrichment (the narrative and scenarios on a Crisis).
_Avoid_: investigation, research, verification (as the family name); bare "enrichment" in field names

**Source kind**:
The kind of **Task** a **Worker** drains, naming where its evidence comes from. Today there is one:
`event.impact_prior.web`, shown to people as **Web search** (the Claude routine searching CLEAR's
Events, its knowledge base, then the web). One **Request enrichment** fans out into one Task per
enabled source kind, so several Workers could propose on the same Event side by side; each proposal
carries its source kind so a person can see who said what. The `impact_prior` in the wire name is
historical: the web Worker proposes signals, not an **ImpactPrior**, and the name stays because
renaming it would need a coordinated release of every Worker for no visible gain. The bare
`event.impact_prior` and `event.impact_prior.clear` (the Dagster drain's LLM-proposed prior) are
retired kinds.
_Avoid_: worker type, provider, channel, tier (that is a label on a single piece of evidence)

**ImpactPrior**:
Named and defined by the CLEAR Domain Ontology: what has typically happened before given a hazard
type, a context and a population, inferred from historical Events similar to the input Event,
with its evidence basis and number of cases. It informs an Estimate and is not itself one. In
CLEAR it is only ever computed from history (`Event.computedImpactPriors`, "From CLEAR's
history"): no **Worker** proposes one and nobody reviews one. The `impact_priors` table holds the
retired whole-prior proposals of V1–V3, kept as history.
_Avoid_: event prior, precedent, history, related events; "impact prior" for what the web Worker
proposes (that is a **CaseProposal**)

**CaseProposal**:
One historical case a web **Worker** found while enriching an Event: a past incident like it,
the source that reports it (URL and verbatim quote), when and where it happened, the figures it
gives, and the CLEAR Event it describes when CLEAR already holds one. Shown to people as a
**proposed signal**: the unit an analyst accepts or rejects. Accepting writes it into CLEAR as a
Signal with its figures as Estimates; it is evidence an **ImpactPrior** is computed from, not one
itself.
_Avoid_: web result, search hit, prior case, impact prior

### Briefs

**Brief**:
A platform admin's hand-picked summary of one area (a country, state or district) over one
**Brief window**: a title, a Markdown-lite summary and closing notes, counts of the area's
Signals, Events and Alerts, and picked Alerts, Events and Signals, each with an optional note.
Emailed to a **Recipient list**. Edited while `draft`; frozen once `sent`. Platform admins only.
_Avoid_: report (ReliefWeb reports, LogIE PAC reports, the analysis PDF), digest (that is the
**Alert Digest**)

**Brief window**:
The rolling period a **Brief** covers: the last 24 hours, 7 days or 30 days by cadence (daily,
weekly, monthly), ending when the Brief was created or last refreshed. Never a calendar day,
week or month.

**Recipient list**:
A named set of email addresses a **Brief** is sent to. Addresses need not belong to CLEAR users;
each carries its own unsubscribe link.
_Avoid_: subscribers (those are alert subscriptions), mailing list

**Alert Digest**:
One email listing several Alerts, instead of one email per Alert. Distinct from a **Brief**, which
a person composes.

Two paths produce one. The `immediately` path is live: `createAlert` writes an **Alert email
queue** row per matching subscriber rather than sending, and `flushAlertEmails` sends — rolling a
recipient's pending Alerts into a single digest when more than
`ALERT_EMAIL_DIGEST_THRESHOLD` were raised for them inside `ALERT_EMAIL_WINDOW_MINUTES`,
and sending one email each below that (clear #1731). The `notifyAlertDigest` path, for users with
daily, weekly or monthly subscriptions, still has no caller and has never gone out; an Alert
belongs in such a digest when one of their active subscriptions at that frequency matches its
Event's type, its location or an ancestor of it, and its severity floor (`matchDigestRecipients`,
`src/services/alert-digest.ts`).

**Alert email queue**:
The durable record that a recipient is owed an email about an Alert (`alert_email_queue`), the
only thing standing between an ingestion burst and a subscriber's inbox. A row is pending until
the message covering it is accepted, which is what makes a flush idempotent. Deliberately not
`userAlerts`: that is the in-app inbox entry, written for every matched user including those with
email off, so it describes a larger audience than email does.

**Digest preview**:
What the daily **Alert Digest** would send for a **Brief**'s area and **Brief window**: each
published Alert it would include and how many subscribers it would reach
(`briefDigestPreview`). Read-only: it writes no user alerts or notifications and sends nothing.
Shown beside a Brief so a person can compare what they picked with what the automatic digest
would have picked.
_Avoid_: digest (on its own, that is the **Alert Digest** itself)

### Decisions

**DecisionRecord**:
One row in `decision_records`: one human judgement on a Signal or case, with who decided, when,
why (where required), the subject and a payload of old and new values. Written by
`recordDecision` in the same transaction as the change: no record, no change. Append-only; a later
decision supersedes an earlier one. Never written for a pipeline write. Not the **Activity log**:
that is best-effort analytics; a DecisionRecord is the record the pipeline must honour (ADR-0024).
_Avoid_: audit log, activity (for a decision)

**Decided field**:
A Signal field a person set — `severity` (stamp `severityCorrectedAt`) or the location (stamp
`locationCorrectedAt`). A pipeline write over it is refused: clear-api keeps the person's value and
returns it with the stamp. The call does not fail.
_Avoid_: locked field, manual override

**Pipeline caller**:
A request `isPipelineCaller(context)` treats as the pipeline. In V1, a request authenticated by an
API key. A session is a person; a CLEAR Agent request carries the user's session, so it is the user's.

### Product analytics

**Activity log**:
The append-only `activity_logs` record of user-initiated actions, one row per action named
`<resource>.<verb>` (e.g. `auth.login`, `user.onboarding_completed`, `analysis.report_exported`).
Rows hold ids and fixed values, never content. IP address and user agent are cleared after 90
days; the row itself stays. `activityStats` counts every action generically, so a new action
needs no schema change.

**Link source**:
The `from` query parameter on every Event link clear-api sends out — `email`, `sms`, `webhook`
or `inbox` (in-app notification or Task) — so analytics can tell which channel brought a user
to the Event.
_Avoid_: utm, referrer

**Analytics opt-out**:
`User.analyticsOptOut` — the user's account-wide choice not to be counted in usage analytics.
Default `false`. Set by the user via `updateProfile`; readable only by the user themselves (null
for everyone else, admins included). clear-mvp reads it from `me` and loads no tracker while it is
`true`, in every browser the user signs in from. It does not affect the **Activity log**, which is
the platform's own audit record.

## Relationships

- The **Portal Shell** frames both the **Developer Portal** and **API Docs**
- **API Docs** is publicly readable; the **Account** footer appears only when a session exists
- The **Portal Shell** shows the same primary nav whether or not an **Account** session exists; **Getting Started** and **API Reference** are public; auth-only destinations (API Keys, Authentication, Usage Analytics, Admin) send anonymous **Developers** through `/portal/login`
- **On This Page** navigates within a single **API Docs** page; the **Portal Shell** navigates between surfaces
- **On This Page** expands only the active section’s subsections; inactive sections stay collapsed to their top-level link
- The **Types scroller** is an optional enhancement inside **On This Page**, not a separate navigation surface; treat it as a stretch goal after expand/highlight/smooth-scroll work
- On phones, the **Portal Shell** uses a **Mobile nav drawer**; desktop keep/collapse width behavior is unchanged
- On phones, **On This Page** is reached via the **On This Page sheet**, not a permanent right column
- Developer HTML surfaces stay server-rendered string templates on the API server; shared chrome lives in one **Portal Shell** module rather than a separate SPA
- On desktop **API Docs**, layout is three reserved columns: **Portal Shell** | content (max-width capped) | **On This Page** (~30% wider than the previous 200px rail, pinned to the right with a gutter — not overlaid on content)
- `GET /docs` resolves the session per request to render the **Portal Shell** (with or without **Account** footer); the docs body HTML stays prebuilt and reusable across requests
- Sign out is one click (no confirmation dialog) from the **Portal Shell** footer on desktop and inside the **Mobile nav drawer** on phones
- Automated tests cover **Portal Shell**, docs page composition (including session-aware shell), and **On This Page** tree/active-section logic; visual CSS polish may be manual
- **Sandbox** is a peer resource linked from the **Portal Shell**, not a tab inside the portal

- A **Push Feed** is a **Data Source**; its Signals enter the same enrichment/event-clustering drain as any other Signal — no quarantine tier
- **X Post Signals** are deduplicated by X post id; a re-delivered post is skipped, never refreshed (engagement metrics are a first-ingest snapshot)
- Tagging by topic (e.g. Sudan/conflict) is expressed through the Signal→**Push Feed** relation, not a tag field

- A **Conversation** belongs to exactly one user; clear-api is its system of record
- A **Conversation** is readable by its owner and, read-only, by platform admins; every admin read is logged
- A **Conversation** keeps what the Agent actually said, even if the owner's access later narrows
- Each **Conversation** turn records what it cost (model, tokens, latency) alongside what was said

- An **Estimate** is never overwritten: a correction is a new Estimate that supersedes the old one, at most once, so a figure's history is a chain. The database refuses an update
- An **Estimate** always states its attribution; where bounds are present, lower bound ≤ value ≤ upper bound
- An **Estimate** follows its Event: visible to whoever may read the Event, deleted with it
- The Event fields `populationAffected` and `populationDisplaced` were backfilled once as `people_affected` and `people_displaced_new` Estimates with method `not_documented`, skipping the pipeline's placeholder defaults. `casualties` has no ontology metric and was not backfilled

- A **Task** has exactly one kind and exactly one subject; at most one Task per subject and kind is open at a time
- **Request enrichment** always fans out: one **Task** per enabled **Source kind**, sharing one request id. A kind that already has an open Task is handed back, not duplicated; only the missing kinds get a new Task. The per-requester daily cap counts requests, not Tasks
- Nothing ever marks an Event "done": proposals from each **Source kind** accumulate and a decider accepts or rejects each on its own
- A claimed **Task** is held under a lease the **Worker** keeps alive by heartbeat; a lapsed lease goes back to the pool at the next claim, and a Task that has used up its attempts is failed with its last error. There is no sweeper
- A requester or a platform admin may cancel a **Task**: a waiting one ends at once; a held one ends at the Worker's next heartbeat, completion or failure, with whatever it produced discarded
- A **Task** is never deleted; what it recorded (requester, Worker, attempts, error, spend) is its history
- Only a **Worker** completes a **Task**; what it produces for an enrichment kind is an **Event enrichment**
- An **Event enrichment** is superseded, never overwritten: a new result is a new record and earlier ones stay (the Domain Ontology's rule for Estimates and ContextObservations). Supersession stays within a **Source kind**: a new proposal from CLEAR data points at the previous one from CLEAR data, never at one from the web, so proposals from different Workers sit side by side
- **Request enrichment** and escalation are independent actions on an Event
- A **CaseProposal** shares the input Event's hazard type and country and is labelled with its own geographic scope; a case from another context enters only by an analyst's explicit decision, never by a **Worker**
- A **Task** whose **Worker** finds no case proposes nothing; the Task records the wire outcome `no_prior_found` ("nothing found") and the Event stays unenriched
- A web **Worker** proposes **CaseProposals**, one per historical case, not a whole **ImpactPrior** (V4). A named person accepts or rejects each case, in the shape of the Domain Ontology's DecisionRecord (rationale required on reject); a rejected case stays, so its source is not proposed again for that Event
- A proposed **CaseProposal** is a Review item in clear-mvp's Inbox, and is also decidable from its Event's page. Accepting one writes it into CLEAR as history: a Signal on the matched or a new historical Event, its figures as Estimates
- An **ImpactPrior** is computed from that history, not reviewed: the median, range and count of the current observed figures of earlier same-hazard Events in the same country (`Event.computedImpactPriors`). Only observed or reported methods count; `not_documented` backfill, model output and prior-derived figures are never a basis The whole-prior proposals and their review (V1–V3) are retired (ADR-0010, 2026-10-08)
- The **CLEAR Agent** is never a **Worker**; backend-triggered work never runs in clear-mvp (its ADR-0006)

- A **Brief**'s counts cover exactly its area and **Brief window**, with `entityStats` semantics (Alerts and Events on their first Signal, Signals on publication, the area including everything inside it), whatever filters a list shows
- A picked **Brief** item stores a snapshot of what it showed, built by clear-api from live data, never by a client. Sending rewrites each snapshot from live data once and then freezes the **Brief**: later reclassification by the pipeline never changes a sent Brief, and a sent Brief rejects every edit
- A **Brief** is emailed only from clear-api, one email per **Recipient list** member who hasn't unsubscribed. Failed emails are counted, never retried automatically
- A **Digest preview** scopes Alerts like a **Brief**'s counts (published only, first Signal in the **Brief window**, area including everything inside it) and matches them with the same rule as the **Alert Digest** (`matchDigestRecipients`), so the two can't drift. It lists only Alerts with at least one daily subscriber

## Example dialogue

> **Dev:** "If someone opens **API Docs** from the home page without logging in, do they see the **Portal Shell**?"
> **Domain expert:** "Yes — same left nav chrome, including Menu items that lead into the **Developer Portal**. They only see the **Account** footer and Sign out after they have a session."

## Flagged ambiguities

- "navbar" / "main navbar" was used for both the old docs top bar and the portal left sidebar — resolved: product language is **Portal Shell** (left sidebar). The old docs top marketing nav is removed on `/docs`.
- "sidebar" alone is ambiguous (portal left vs docs left vs right TOC) — resolved: **Portal Shell** (left), **On This Page** (right); the docs-only left sidebar is removed.
- "escalate" — in code, `escalateEvent` raises an Event to a published Alert; in the CLEAR Domain Ontology, escalation turns an Event into a Crisis and requires a DecisionRecord. Unresolved; for the ontology owner. Neither meaning is **Request enrichment**.
- "agent" — clear-mvp reserves it for the one **CLEAR Agent**; the Domain Ontology uses "Event web agent" and "Context web agent" for background collectors. Resolved for this repo: the runtime term is **Worker**; the overload is raised with the ontology owner.
- "event prior" — resolved: the Domain Ontology already defines **ImpactPrior**, which is the concept meant.
- "static HTML app" vs SPA — resolved for this work: keep Bun/Express HTML string templates; extract a shared **Portal Shell** module; keep **API Docs** prebuild + in-memory cache. No separate frontend framework.
