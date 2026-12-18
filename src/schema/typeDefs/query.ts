import { gql } from "graphql-tag";

export const queryTypeDef = gql`
  type Query {
    """Returns the currently authenticated user, or null if not signed in."""
    me: User

    """List all users."""
    users: [User!]!

    """Look up a user by ID."""
    user(id: String!): User

    """List alerts. Requires authentication. Admins may omit teamId to list all; non-admins must provide a teamId for a team they belong to."""
    alerts(status: AlertStatus, teamId: String, includeDummy: Boolean): [Alert!]!

    """Look up an alert by ID. Requires authentication. Non-admins can only access alerts within their team scope."""
    alert(id: String!): Alert

    """Data sources opened to one API-only developer. Admin only."""
    apiSignalSourceGrants(userId: String!): [ApiSignalSourceGrant!]!

    """List signals. Requires authentication. includeDummy defaults to false."""
    signals(teamId: String, includeDummy: Boolean): [Signal!]!

    """Look up a signal by ID. Requires authentication. Non-admins can only access signals within their team scope."""
    signal(id: String!): Signal

    """List signals by location. Returns all signals whose origin, destination, or general location is within the given location (including descendants)."""
    signalsByLocation(locationId: String!): [Signal!]!

    """Signal Location challenges by status (for map dual-pin rendering).
    Team-scoped like signals when teamId is given (challenges whose Signal is
    in the team's area). status is "consideration" (open, the default),
    "accepted", "corrected", "declined" or "superseded"."""
    signalLocationChallenges(teamId: String, status: String): [SignalLocationChallenge!]!

    """Open Location challenges the caller can decide, newest first: for a team
    admin, those filed for the teams they administer (or just teamId, one of
    them); for a platform admin, all of them (or just teamId's). The caller's
    own are included. At most \`first\` (default and maximum 200)."""
    signalLocationChallengesToDecide(
      """Only this team's challenges."""
      teamId: String
      """Max rows to return (1 to 200, default 200)."""
      first: Int
    ): [SignalLocationChallenge!]!

    """The unresolved place-name queue: place names that geocoding could not
    place inside a Signal's area (ADR-0019). Open rows come first, then the
    rows with the most Signals. Auth: a platform admin reads every row; a
    team admin reads the rows whose state is inside the areas of the teams
    they administer (a row with no state needs a team that covers the whole
    country). Other roles get FORBIDDEN."""
    unresolvedPlaceNames(
      """Only rows in this state. Omit for every state, open rows first."""
      status: UnresolvedPlaceNameStatus
      """Only rows of this country (ISO-3166-1 alpha-2)."""
      countryCode: String
      """Only rows of this area. A country keeps all its rows. A state, or a
      place under a state, keeps the rows of that state."""
      areaLocationId: String
      """Only rows by their place research: a result of any outcome, one
      outcome, or no result. The newest place proposal of a row counts; an
      older one is history. The order of the list does not change."""
      research: UnresolvedPlaceNameResearchFilter
      """Max rows to return (1 to 200, default 50)."""
      first: Int
      """Rows to skip (default 0)."""
      offset: Int
    ): UnresolvedPlaceNamesPage!

    """One row of the unresolved place-name queue, or null when there is
    none. For a client that follows one row, for example its place research
    (\`research\`), without reading the list again. Auth: a platform admin,
    or a team admin when the row is inside their team's area (FORBIDDEN
    otherwise)."""
    unresolvedPlaceName(id: String!): UnresolvedPlaceName

    """Places a queued name can mean, for a decider: up to 5 GeoNames
    candidates and up to 5 CLEAR districts or landmarks with a similar name,
    in one country. Candidates inside \`withinLocationId\` come first, then the
    most similar, then the nearest. Computed on each call. Auth: a platform
    admin or a team admin."""
    placeNameSuggestions(
      """The name as written (Latin script)."""
      name: String!
      """The Arabic spelling, when known. Matched exactly."""
      nameAr: String
      """ISO-3166-1 alpha-2 (SD, VE, AF)."""
      countryCode: String!
      """The row's state, or another area. Sets \`insideArea\` and \`distanceKm\`."""
      withinLocationId: String
    ): [PlaceNameSuggestion!]!

    """The place alias list (ADR-0019): the spellings CLEAR maps to its own
    locations, newest first. Auth: a platform admin or a team admin. Every
    decider reads every alias; \`canEdit\` says which ones the caller may
    change."""
    placeAliases(
      """Only aliases of this country (ISO-3166-1 alpha-2)."""
      countryCode: String
      """Matches the spelling (normalised, or as shown) or the target's name."""
      search: String
      """Only aliases with this scope."""
      scopeLocationId: String
      source: PlaceAliasSource
      """Max rows to return (1 to 200, default 50)."""
      first: Int
      """The \`endCursor\` of the page before."""
      after: String
    ): PlaceAliasesPage!

    """The existing admin area a point falls in (district, else state, else
    country), or null when it is outside the areas CLEAR covers. Lets a client
    show where a corrected point would be placed before filing it."""
    locationPlacement(
      """Latitude of the point, -90 to 90."""
      lat: Float!
      """Longitude of the point, -180 to 180."""
      lng: Float!
    ): Location

    """Signals awaiting their first grouping (status = NEW, not retracted, not
    yet linked to any event), oldest-first — the Dagster event-driven drain.
    \`source\` filters by DataSource name (e.g. "acled"); \`first\` caps the
    batch (default 100, max 500). Admin/pipeline only."""
    pendingSignals(first: Int, source: String): [Signal!]!

    """Signals whose events must be re-aggregated: status NEEDS_RECOMPUTE, or
    NEW but already linked to an event. Includes retracted rows, since removing
    them from event totals is the work. Oldest-first; \`first\` caps the batch
    (default 100, max 500). Admin/pipeline only."""
    pendingRecomputes(first: Int): [Signal!]!

    """An event's live (non-retracted) member signals, newest first. Uncapped
    unless \`first\` is given. Admin/pipeline only."""
    eventMembers(eventId: String!, first: Int): [Signal!]!

    """The decisions feed (ADR-0024): DecisionRecords with a sequence greater
    than \`sinceSequence\`, in sequence order, one page at a time. Start at 0;
    pass each page's \`lastSequence\` back as \`sinceSequence\`. Ordered by
    \`sequence\` only, never by \`decidedAt\`. A rolled-back transaction uses a
    sequence number, so gaps are normal: keep reading after the last row
    returned. Records commit in sequence order, so the feed never passes a
    record whose transaction is still open. \`types\` keeps only those decision types (all when omitted or
    empty). \`first\` is the page size: 500 by default, at most 1000 (a larger
    value is cut to 1000). Admin and pipeline only."""
    decisions(sinceSequence: Int!, types: [DecisionType!], first: Int = 500): DecisionPage!

    """List events. Requires authentication. includeDummy defaults to false.
    Paged mode (the pipeline): pass \`first\` (at most 1000; a larger value is
    cut to 1000), and \`after\` with the last id of the previous page. Rows
    come in id order, and the next page starts after \`after\`. Keep reading
    until a page comes back empty. \`limit\` (newest by lastSignalCreatedAt, at
    most 5000) applies only outside paged mode; with \`first\` or \`after\` it
    is ignored."""
    events(teamId: String, includeDummy: Boolean, lastSignalSince: DateTime, limit: Int, first: Int, after: String): [Event!]!

    """Look up an event by ID. Requires authentication. Non-admins can only access events within their team scope."""
    event(id: String!): Event

    """
    Resolve a public share-link to its cached event snapshot. No auth -
    the (eventId, token) pair from the URL is the gate, and the snapshot
    only contains the safe fields enumerated on \`PublicEvent\`. Returns
    null when the Redis cache has no entry for that pair (link expired,
    revoked, or evicted under memory pressure - caller treats all three
    the same).
    """
    publicEvent(eventId: String!, token: String!): PublicEvent

    """
    Look up the most recently-minted public share link for an event,
    if one still exists in the cache. The Share modal calls this on
    open so it can reuse an existing link rather than minting a fresh
    token every time. Returns null when no live link exists - the
    caller then mints one via \`createPublicEventLink\`. Requires
    \`requireContentReader\` (admin / member); pending users
    are blocked.
    """
    existingPublicEventLink(eventId: String!): CreatePublicEventLinkResult

    """Events awaiting an alert (severity >= minSeverity AND no alert row yet AND
    a signal within the last \`maxAgeHours\` AND at least one NRC-relevant type —
    events whose types are all out-of-interest never alert, so they are not
    queued), oldest-first by the event's earliest-signal timestamp — the Dagster
    alert-stage queue. \`first\` caps the
    batch (default 100, max 500); \`minSeverity\` floors the severity (default 4);
    \`maxAgeHours\` bounds staleness TWICE, at the same value: the latest signal's
    publication time (when we heard), so the historical backlog and backdated
    backfill never alert; and the event's \`startedAt\` (when it began), so a fresh
    post about a months-old incident does not either. An event with no resolvable
    onset passes the second bound — for a breaking-news feed that is the normal
    case — and is held only by the first (default 48; 0 disables both).
    Admin/pipeline only."""
    eventsPendingAlert(first: Int = 100, minSeverity: Int = 4, maxAgeHours: Int = 48): [Event!]!

    """List events by location. Returns all events whose origin, destination, or general location is within the given location (including descendants)."""
    eventsByLocation(locationId: String!): [Event!]!

    """List alerts by location. Returns all alerts whose event's location is within the given location (including descendants)."""
    alertsByLocation(locationId: String!, status: AlertStatus): [Alert!]!

    """List all data sources."""
    dataSources: [DataSource!]!

    """Look up a data source by ID."""
    dataSource(id: String!): DataSource

    """
    List locations, optionally filtered by hierarchy level (0 = country, 1 = state, etc.)
    and scoped to part of the hierarchy. \`within\` keeps only locations that are one of the
    given IDs or descend from one, so \`locations(level: 2, within: [stateId])\` returns that
    state's districts. Omitted or empty means no scope.
    """
    locations(level: Int, within: [String!]): [Location!]!

    """
    The admin-2 districts inside \`within\` (a country or state scope, matched by
    id or ancestry), each with only the Needs Assessment metadata — OCHA 3W
    (\`ocha_3w\`) and MSNA severity (\`msna_severity_082025\`) — and with the large
    unused MSNA \`raw\` key removed. One batched query for the whole scope, so the
    Needs tab does not fan out to one request per district.
    """
    admin2Needs(within: [String!]!): [DistrictNeeds!]!

    """Look up a location by ID."""
    location(id: String!): Location

    """List notifications, optionally filtered by status."""
    notifications(status: NotificationStatus): [Notification!]!

    """Look up a notification by ID."""
    notification(id: String!): Notification

    """List all feature flags."""
    featureFlags: [FeatureFlag!]!

    """Look up a feature flag by its unique key."""
    featureFlag(key: String!): FeatureFlag

    """List all disaster type classifications (flat list of level-3 rows)."""
    disasterTypes: [DisasterType!]!

    """Look up a disaster type by ID."""
    disasterType(id: String!): DisasterType

    """List disaster types grouped into the 3-level hierarchy (level1 > level2 > level3)."""
    disasterTypeHierarchy: [DisasterLevel1!]!

    """List metadata entries for a location, optionally filtered by type.
    By default only the CURRENT value is returned (validTo is null). Pass
    current: false to include the full history."""
    locationMetadata(locationId: String!, type: String, current: Boolean): [LocationMetadata!]!

    """List every locationMetadata entry of a given type across all locations.
    By default only current values. Pass current: false for the full history."""
    allLocationMetadata(type: String!, current: Boolean): [LocationMetadata!]!

    """History of a (location, type) pair - newest first. Includes the current
    row plus every superseded one."""
    locationMetadataHistory(locationId: String!, type: String!): [LocationMetadata!]!

    """List all API keys belonging to the authenticated user. Requires authentication."""
    myApiKeys: [ApiKey!]!

    # ─── Agent Conversations ───────────────────────────────────────────────────
    """A CLEAR Agent Conversation by id: your own, or anyone's for a platform
    admin (read-only, and logged as \`conversation.admin_read\`). Null if no
    Conversation has that id; FORBIDDEN if it belongs to another user.
    Approved users only."""
    conversation(id: String!): Conversation

    """Your CLEAR Agent Conversations, most recently active first. Approved
    users only."""
    myConversations(
      """Max rows to return (1–100, default 20)."""
      first: Int = 20
      """The \`cursor\` of the last Conversation on the previous page. Omit
      for the first page."""
      after: String
    ): [Conversation!]!

    """Messages from your own Conversations by id (at most 200), oldest
    first. Ids you don't own are left out. The CLEAR Agent's memory uses this
    to resolve messages it knows only by id. Approved users only."""
    conversationMessagesByIds(ids: [String!]!): [ConversationMessage!]!

    """Your daily CLEAR Agent budget: the limit, what you've spent since UTC
    midnight, and when it resets. Approved users only."""
    myAgentBudget: AgentBudget!

    """Your CLEAR Agent working memory, or null if the Agent hasn't saved any.
    Approved users only."""
    myAgentWorkingMemory: AgentWorkingMemory

    """Admin audit: one user's Conversations, most recently active first.
    Read-only; each call is logged as \`conversation.admin_read\`. Admin only."""
    userConversations(
      userId: String!
      """Max rows to return (1–100, default 20)."""
      first: Int = 20
      """The \`cursor\` of the last Conversation on the previous page."""
      after: String
    ): [Conversation!]!

    # ─── Organisations & Teams ─────────────────────────────────────────────────
    """List organisations the authenticated user belongs to."""
    myOrganisations: [Organisation!]!

    """Look up an organisation by ID. Requires membership or global admin."""
    organisation(id: String!): Organisation

    """List teams the authenticated user belongs to."""
    myTeams: [Team!]!

    """Look up a team by ID. Requires membership or global admin."""
    team(id: String!): Team

    # ─── Invitations ──────────────────────────────────────────────────────────
    """List pending invitations for an organisation. Requires org admin."""
    pendingInvites(organisationId: String!): [Invitation!]!

    """Look up an invitation by token (public - used on accept-invite page)."""
    invitationByToken(token: String!): InvitationInfo

    # ─── Alert Subscriptions ────────────────────────────────────────────────
    """List the authenticated user's alert subscriptions."""
    myAlertSubscriptions: [AlertSubscription!]!

    """List all alert subscriptions for a location (admin only)."""
    alertSubscriptionsByLocation(locationId: String!): [AlertSubscription!]!

    # ─── Crises ────────────────────────────────────────────────────────────────
    """List all crises."""
    crises: [Crisis!]!

    """Look up a crisis by ID."""
    crisis(id: String!): Crisis

    """Crises awaiting enrichment (enrichmentStatus = PENDING), oldest-first — the
    Dagster enrichment drain. \`first\` caps the batch (default 100, max 500).
    Admin/pipeline only."""
    pendingCrises(first: Int): [Crisis!]!

    # ─── Paginated lists ───────────────────────────────────────────────────────
    """Paginated alerts feed with severity / location / type / date filters and
    explicit ordering. Use this instead of \`alerts(...)\` when the UI needs
    pages or a totalCount."""
    alertsPage(input: AlertsPageInput): AlertsPage!

    """Paginated events feed (same filter shape as alertsPage, plus event-only
    options). Honours teamId as a location-scope filter."""
    eventsPage(input: EventsPageInput): EventsPage!

    """Paginated signals feed with source-based filtering."""
    signalsPage(input: SignalsPageInput): SignalsPage!

    # ─── Stats ─────────────────────────────────────────────────────────────────
    """Cross-entity stats query - returns a total plus optional buckets grouped
    by type / severity / day / week / month. Filter shape mirrors the page
    queries so a "current view" can compute its own counts."""
    entityStats(input: EntityStatsInput!): EntityStats!

    # ─── Geocoder cache ──────────────────────────────────────────────────────
    """Look up a cached Nominatim geocoder response by query hash. Returns
    null when the entry is missing or expired (admin/pipeline only)."""
    nominatimCacheEntry(queryHash: String!): NominatimCacheEntry

    # ─── Feedback ────────────────────────────────────────────────────────────
    """
    All user feedback on events, signals and crises, newest first. Admin
    only. A call with an API key also needs the \`feedback:read\` scope (or a
    full key). System audit rows are left out.
    """
    feedbacks(input: FeedbacksPageInput): FeedbacksPage!

    # ─── Analytics / audit ───────────────────────────────────────────────────
    """Paginated activity log. Admin only. Newest first."""
    activityLogs(
      filter: ActivityLogFilterInput
      limit: Int = 50
      offset: Int = 0
    ): [ActivityLog!]!

    """Aggregated activity counts + per-user + per-day breakdown for the
    admin dashboard. Admin only. Default window: last 30 days."""
    activityStats(from: DateTime, to: DateTime): ActivityStats!

    """CLEAR Agent usage aggregates (turns, distinct users, cost, tokens, and
    turns by route) from usage metadata only; message content is never read.
    Admin only. Default window: last 30 days."""
    agentUsageStats(from: DateTime, to: DateTime): AgentUsageStats!

    """Monthly NRC aggregate export as CSV: one row per month, organisation,
    team and team role, with distinct active users, action count, Agent
    turns and Agent cost. Global admins are excluded and groups with fewer
    than 5 distinct people are left out. Admin only. Default window: the
    last 12 calendar months (UTC)."""
    nrcActivityExport(from: DateTime, to: DateTime): String!

    """Point-in-time user-engagement summary: DAU, WAU, MAU, and the
    DAU/MAU stickiness ratio. Derived from auth.login activity. Admin
    only. \`asOf\` defaults to NOW(); pass a historical timestamp to
    compute as-of that date."""
    userEngagement(asOf: DateTime): UserEngagementMetrics!

    """Daily Active Users time series - one point per UTC date in the
    window. Admin only. Days with zero logins are omitted; the dashboard
    can backfill them client-side when plotting."""
    dauSeries(from: DateTime!, to: DateTime!): [DauPoint!]!

    """Monthly Active Users time series - one point per UTC calendar
    month in the window. Admin only."""
    mauSeries(from: DateTime!, to: DateTime!): [MauPoint!]!

    """Time to detection: how soon after an Event's onset CLEAR received its
    first ingested Signal, in whole days, over a range (default: the last 12
    ISO weeks) and optionally one location. Counts only. Admin only. Refuses
    an inverted range or one over 364 days with BAD_USER_INPUT. See
    \`DetectionMetrics\` and ADR-0011."""
    detectionMetrics(input: DetectionMetricsInput): DetectionMetrics!

    """Location precision: how finely CLEAR placed the Signals it ingested, by
    the level of each Signal's location (none, country, state, district,
    point), per source and ISO week of the instant it was located, over a
    range (default: the last 12 ISO weeks), optionally one location and some
    sources. Counts only. Admin only. Refuses an inverted range or one over
    364 days with BAD_USER_INPUT. See \`LocationPrecisionMetrics\` and ADR-0012."""
    locationPrecisionMetrics(input: LocationPrecisionMetricsInput): LocationPrecisionMetrics!

    """Source scorecard v1 (#1615): per data source, over a range of UTC
    days (default: the last 30), the ingested Signals per day, the days with
    none, freshness against the expected cadence (a source with none is
    listed as \`NO_CADENCE_SET\`) and the ingest lag (median, p90).
    Read-only, counts only. Admin and the pipeline's service role (which
    exports it to the operations dashboard). Refuses an inverted range or
    one over 92 days with BAD_USER_INPUT. See \`SourceScorecard\`."""
    sourceScorecard(input: SourceScorecardInput): SourceScorecard!

    """CLEAR Agent usage: cost, latency, turns, Conversations, users, tool
    calls and the pages questions came from, over a range (default: the last
    12 ISO weeks). A turn is an Answer with recorded usage. Counts, sums and
    averages only. Admin only. Refuses an inverted range or one over 364 days
    with BAD_USER_INPUT. Selecting \`recentQuestions\` is logged as
    \`conversation.admin_read\`. See \`AgentMetrics\` and ADR-0013."""
    agentMetrics(input: AgentMetricsInput): AgentMetrics!

    """The metrics the admin /metrics page can plot over time, in registry
    order: key, name, dimension, unit, method text, time basis and whether the
    series can be grouped by source. Admin only. See ADR-0015."""
    metricDefinitions: [MetricDefinition!]!

    """One metric over a range as a share per bucket (numerator and
    denominator) by day, ISO week or calendar month, optionally grouped by
    source. Read from the service that owns the metric, so it equals that
    metric's own query row for row. Counts only. Admin only. Refuses a
    grouping the metric lacks, an inverted range or one over 364 days with
    BAD_USER_INPUT. See \`MetricSeries\` and ADR-0015."""
    metricSeries(input: MetricSeriesInput!): MetricSeries!

    """
    The Replay runs that re-located a Signal in the range, newest first, at
    most 50 (ADR-0020). Each can be drawn as a second line on location
    precision: \`metricSeries\` with \`replayRunId\`. Range rules as
    \`metricSeries\`. Platform admin only.
    """
    locationReplayRuns(input: LocationReplayRunsInput): [LocationReplayRun!]!

    """The changes that should move a metric (deploys, imports, prompt
    changes), oldest first, in a range and optionally for one metric, drawn
    as markers on the /metrics charts. Admin only. See \`MetricAnnotation\`
    and ADR-0016."""
    metricAnnotations(input: MetricAnnotationsInput): [MetricAnnotation!]!
    # ─── Pipeline config ───────────────────────────────────────────────────────
    """The countries the CLEAR pipeline publishes a Situation Analysis for, with
    each Country's bounding box. The scheduled publisher reads this to know which
    countries to run. Requires authentication."""
    pipelineCountries: [PipelineCountry!]!

    """Translation rows currently stored for an entity, one per locale.
    Admin/pipeline only. Used by clear-pipeline to compare stored source
    hashes against the canonical row and decide which fields to re-translate."""
    translations(entityType: String!, entityId: String!): [TranslationRow!]!

    """Entities enqueued for (re)translation, oldest-first — the Dagster
    translation drain (durable replacement for the lazy-on-read Celery enqueue).
    Optional entityType/locale filters; \`first\` caps the batch (default 100, max
    500). Admin/pipeline only."""
    pendingTranslations(first: Int, entityType: String, locale: String): [TranslationQueueItem!]!

    """Per-(entityType, locale) translation coverage snapshot for the
    admin dashboard. Admin only. Each row reports canonicalCount (how
    many entities of that type exist) and translatedCount (how many
    have a translation row for that locale). Coverage = translated /
    canonical."""
    translationCoverage: [TranslationCoverage!]!

    """IDs of entities of the given type that have NO translation row
    for the given locale. Admin/pipeline only. Lets the backfill
    driver enqueue only entities the worker would actually translate,
    instead of relying on per-task staleness diffs to no-op thousands
    of already-current rounds. Stale rows (row exists but hashes are
    out of date) are NOT returned here - they're rare and handled by
    the per-entity enrichment hooks."""
    entitiesMissingTranslation(entityType: String!, locale: String!): [ID!]!

    # ─── Knowledge base ────────────────────────────────────────────────────────
    """Resolve a knowledge-base location reference to a \`locations.id\`.
    Pcode wins over name; \`adminLevel\` narrows the name match so a
    village that shares its state's name doesn't collide. Returns null
    when neither the pcode nor the name matches - the ingest keeps the
    raw pcode on the row so a future backfill can re-resolve. A name given
    without \`adminLevel\` that matches more than one admin level is
    ambiguous and also returns null (rather than guessing the deepest
    match), so an unlevelled name never silently lands on the wrong tier.
    Admin / pipeline only."""
    resolveKnowledgebaseLocation(
      pcode: String
      name: String
      adminLevel: Int
    ): String

    """Resolve a place name against CLEAR's place aliases, then the offline
    GeoNames gazetteer - the first tier of the hybrid geo-resolver. A place
    alias (ADR-0019) wins: the same normalised name and country, and a scope
    that is the whole country or holds \`withinLocationId\`. Its hit has
    \`source: ALIAS\` and a \`locationId\`, with the location's point as the
    coordinates. Then GeoNames (\`source: GEONAMES\`): an exact normalised-name
    match, then a \`pg_trgm\` fuzzy match. On each tier a populated place
    (feature class P) comes before an admin area (class A), so a town wins
    against the district record of the same name; the more populous breaks a
    tie. \`countryCode\`
    (ISO-3166-1 alpha-2, e.g. \"SD\") scopes the search; omit to search every
    loaded country. \`minSimilarity\` (default 0.4) floors the fuzzy match.
    Arabic names (GeoNames' Arabic alternate names) match exactly only: no
    fuzzy tier. \`withinLocationId\` keeps only matches strictly inside that
    location's geometry (null for an unknown id or one without geometry), so
    a same-named place elsewhere can't win on population. Returns null on no
    match - the geoparser then falls back to LocationIQ for landmarks/POIs
    the gazetteer lacks. Admin / pipeline only."""
    resolveGazetteerLocation(
      name: String!
      countryCode: String
      minSimilarity: Float
      withinLocationId: String
    ): GazetteerHit

    """Hybrid dense + BM25 retrieval over the knowledge base, fused
    with Reciprocal Rank Fusion (k=60) and returned in descending
    score order. Both retrievers run in parallel over the same filter
    set; each contributes up to 50 candidates before fusion. The
    embedding provider is the one configured in the environment -
    keep the write and read sides on the same provider or turn on
    \`filters.currentEmbeddingModelOnly\` to guarantee vector-space
    consistency. Requires any authenticated content reader.

    Two tiers are searched (ADR-0006): the ReliefWeb report KB (state /
    analysis) and the incident index (event cards, always fresh). Each
    tier is retrieved + RRF-fused independently, then merged tier-aware
    so the few short incident cards are never buried by the many dense
    report chunks. \`mode\` picks the merge: FRAME (a location+time frame
    with little topical text — the situation-analysis case) returns a
    report band + a quota-bounded incident band ordered by recency +
    severity; TOPICAL (a strong free-text query — the chatbot case)
    interleaves by relevance, gating weak incidents. AUTO picks FRAME
    when the query is effectively empty/frame-only, else TOPICAL. Every
    hit carries its \`tier\`."""
    searchKnowledgebase(
      query: String!
      filters: KnowledgebaseFilters
      limit: Int = 10
      """Which tiers to search. Default: both (the KB is always fresh). Pass
      [report] to get the pre-ADR-0006 report-only behaviour."""
      tiers: [KnowledgebaseTier!]
      mode: KnowledgebaseSearchMode = AUTO
      """When true, append a band of the most relevant FIGURE hits (charts /
      maps / infographics) AFTER the normal text results — the RAG-with-figures
      case: a chatbot gets its answer context plus supporting visuals in one
      call. Figure hits carry \`figureS3Key\` / \`figureImageUrl\`, so split the
      band off by \`figureS3Key != null\`; their scores sit just below the text
      hits. These are IN ADDITION to \`limit\` (they don't displace text), and
      deduped against any figure that already ranked into the main results.
      No-op when \`filters.figuresOnly\` is set (that's already figures-only) or
      the report tier isn't searched. Default false."""
      includeFigures: Boolean = false
      """How many figures the \`includeFigures\` band may add (1–20). Default 6."""
      figureLimit: Int = 6
    ): [KnowledgebaseHit!]!

    """Find whole REPORTS (not chunks) and get a download link — the Cap 3
    read path ("fetch me the UNHCR report on X between these dates"). Groups
    the knowledgebase by \`reportId\` and returns one \`ReportHit\` per report,
    each with a presigned PDF \`downloadUrl\`.

    Two modes, picked by whether \`query\` is a non-empty topical string:
      - With a query: semantic retrieval over report chunks, grouped to the
        best-matching chunk per report, ordered by that best similarity.
      - Without a query: a filter/date listing ordered by \`publishedAt\`
        descending (most recent first).

    \`source\` is a case-insensitive substring matched against the report
    title and source URL (e.g. "UNHCR"). \`publishedRange\` filters on the
    report's publication date (distinct from \`filters.timeRange\`, which is
    the chunk's extracted EVENT window). \`filters\` applies the same
    location / event-type / sector scoping as \`searchKnowledgebase\`.
    Requires any authenticated content reader."""
    searchReports(
      """Topical query. Omit or pass empty for a pure filter/date listing."""
      query: String
      filters: KnowledgebaseFilters
      """Filter on the report's PUBLICATION date (inclusive)."""
      publishedRange: DateRangeInput
      """Case-insensitive substring on report title / source URL (e.g. a
      publisher like "UNHCR" or "OCHA")."""
      source: String
      limit: Int = 20
    ): [ReportHit!]!

    """Natural-language front door to \`searchReports\` (the "NL on top of
    structured" layer). Parses a free-text question — e.g. "fetch me the UNHCR
    report on flooding in Sudan between March and June 2024" — into the
    structured arguments (\`source\`, publication-date window, country scope, and
    the residual topical query) and runs the same report search. Returns BOTH
    the parsed \`interpreted\` filters and the \`reports\`, so a caller can show
    how the question was understood and, if it's wrong, call \`searchReports\`
    directly with corrected arguments.

    Parsing is deterministic (no LLM): it recognises a curated set of
    publishers, common date phrasings, and country names from the locations
    table. Anything it doesn't recognise simply stays in the topical query,
    which still finds the report by content. Requires any authenticated content
    reader."""
    searchReportsNaturalLanguage(question: String!, limit: Int = 20): NlReportSearch!

    """Figures (from \`report_figures\`) whose report is in the knowledgebase but
    whose figure chunk isn't present yet — the work list for the figure→KB sync
    (clear-pipeline). Returns ALL figures for each report that needs syncing (not
    just the missing ones) so the caller can \`figuresOnly\`-upsert the complete
    set per report. Bounded by \`limit\` REPORTS (not figures), oldest report id
    first. admin/pipeline only."""
    reportFiguresPendingKbMerge(limit: Int = 50): [ReportFigureForMerge!]!

    """Poll a Dagster run kicked off by \`uploadKnowledgebaseDocument\`.
    Returns null when the runId doesn't exist on this Dagster instance
    (e.g. Dagster was restarted with a fresh instance store, or the
    runId was recorded against a different DAGSTER_URL). Requires any
    authenticated content reader."""
    knowledgebaseIngestJob(runId: String!): KnowledgebaseIngestJob

    # ─── Structured datapoints - Layer 2 read path ─────────────────────
    """One report's extracted structured datapoints. Returns null when
    no extraction has been persisted yet (report ingested via vector
    RAG but the datapoint pipeline hasn't caught up). Requires any
    authenticated content reader."""
    reportDatapoint(reportId: String!): ReportDatapoint

    # ─── Situation analysis ──────────────────────────────────────────
    """Current situation-analysis snapshot for one bucket of a country.
    Buckets are keyed \`(countryLocationId, windowKind, windowStart)\`.
    By default reads the yearly bucket, where \`year\` derives
    \`windowStart = Jan 1\` server-side and falls back to \`year(now())\`
    when null - the dashboard's usual call. Pass \`windowKind\` +
    \`windowStart\` instead to read a finer bucket (e.g. monthly, to diff
    one month against the previous). Returns null when no snapshot
    exists - the dashboard should render an empty state and wait for the
    next weekly generation. Requires any authenticated content reader."""
    situationAnalysis(
      countryLocationId: String!
      year: Int
      """Bucket granularity, part of the bucket key. Defaults to
      \`yearly\`. The pipeline owns this taxonomy (currently \`yearly\`
      and \`monthly\`), so it is not validated against a fixed list here -
      an unknown value simply matches no row and returns null."""
      windowKind: String
      """Exact bucket start, matched for equality. Required when
      \`windowKind\` is anything other than \`yearly\`, because a year
      alone cannot identify a finer bucket. Must be the same instant the
      writer used (midnight UTC on the first day of the window), so pass
      the value the pipeline computed rather than reconstructing it.
      \`windowEnd\` is never matched on."""
      windowStart: DateTime
      """Historical read - return the version that was current at
      this timestamp (defaults to now)."""
      asOf: DateTime
      """Pin the read to a payload schema version. Defaults to the most
      recently written version for the bucket. Versions coexist rather
      than supersede - an older payload shape stays readable, so pass
      this to keep a client on a shape it understands. Read
      \`schemaVersion\` off the returned row to see what you got."""
      schemaVersion: String
    ): SituationAnalysis

    """Trend / history view - one row per year for a country, current
    versions only, newest year first. Never mixes schema versions: a
    bump changes what the numbers mean, so one series is always one
    version. Requires any authenticated content reader."""
    situationAnalysesForCountry(
      countryLocationId: String!
      limit: Int = 5
      """Pin the trend to a payload schema version. Defaults to the
      country's most recently written version. Pass an older one to
      chart a historical payload shape."""
      schemaVersion: String
    ): [SituationAnalysis!]!

    """Read one situation-analysis snapshot by its row id, including
    superseded history rows (the bucket-keyed \`situationAnalysis\` query
    only returns the current row). Used by the translation pipeline to
    fetch a specific generation's canonical prose. \`data\` is overlaid
    with the caller's locale translation like every other read — the
    pipeline calls it as \`en\` and gets canonical text back. Requires any
    authenticated content reader."""
    situationAnalysisById(id: String!): SituationAnalysis

    """Unified frame-scoped analysis (ADR-0007). Reads the current row for a
    FRAME (locationIds / eventTypes / needSectors / window) — the generalised
    successor to \`situationAnalysis\`, and the read path for "crisis
    overview" frames. \`windowEnd\` null in the frame reads the rolling
    ("to present") row. Pass \`asOf\` for a historical read and
    \`schemaVersion\` to pin a payload shape. Returns null when no analysis
    exists for the frame yet. Requires any authenticated content reader."""
    analysis(
      frame: AnalysisFrameInput!
      asOf: DateTime
      schemaVersion: String
    ): Analysis

    """Read one analysis by row id, including superseded history rows (the
    frame-keyed \`analysis\` query only returns the current row). Requires any
    authenticated content reader."""
    analysisById(id: String!): Analysis

    """Read the current per-node deep-dive results for a frame
    (analysis-node-deepdive) — the L2/L3 leaves generated on demand, one row per
    taxonomy node (ordered by depth then key). Pass \`schemaVersion\` to pin the
    payload shape. Requires any authenticated content reader."""
    nodeAnalyses(frame: AnalysisFrameInput!, schemaVersion: String!): [NodeAnalysis!]!

    """List analysis automation subscriptions (ADR-0007 §5). Optionally scope
    to a team or to enabled rows only. Requires any authenticated content
    reader."""
    analysisAutomations(teamId: String, enabledOnly: Boolean): [AnalysisAutomation!]!

    """One analysis automation, for its title, discussion, and evidence.
    A content reader on the owning team, or any content reader for a
    system-owned automation. Null when the id is unknown."""
    analysisAutomation(id: String!): AnalysisAutomation

    """Pipeline drain (ADR-0007 §4): the oldest PENDING on-demand analysis
    requests, so the generation sensor can pick them up. Admin / pipeline only."""
    pendingAnalyses(limit: Int): [AnalysisRequest!]!

    """Scheduler drain (ADR-0007 §5): enabled analysis automations that are DUE
    (never run, or their nextRunAt has passed). The pipeline groups them by
    frame and regenerates each at the minimum cadence across subscribers.
    Admin / pipeline only."""
    dueAnalysisAutomations(limit: Int): [AnalysisAutomation!]!

    """Latest-evidence watermark for a frame (ADR-0008) over the \`knowledgebase\`
    retrieval corpus — \`latestEvidenceAt\` (max ingestion time) + \`evidenceCount\`.
    The pipeline drains compare it to the live analysis's \`generatedAt\` to decide
    whether new evidence warrants a regeneration. Admin / pipeline only."""
    frameEvidenceWatermark(frame: AnalysisFrameInput!): FrameEvidenceWatermark!

    """Captured infographics (charts/maps/tables/composite panels) filtered by the
    SAME params as text — location / event type / need sector / time / kind — so a
    figure can be attached to an answer scoped to a place + topic + period. Powers
    figure attachment + on-demand infographic generation. Array filters match ANY
    tag; time overlaps the window. Any authenticated content reader."""
    reportFigures(
      reportId: String
      locationIds: [String!]
      eventTypes: [String!]
      needSectors: [String!]
      kinds: [String!]
      timeRangeStart: DateTime
      timeRangeEnd: DateTime
      """Max rows to return (1–200, default 50)."""
      first: Int = 50
      """Cursor for pagination: the \`id\` of the last figure from the previous
      page. Rows after it (in the stable extractedAt/pageNumber/id order) are
      returned. Omit for the first page; a report's figures are capped well
      under 200 so most callers never need this."""
      after: String
    ): [ReportFigure!]!

    """True when at least one current \`aggregated_datapoints\` row
    exists for the given schema version. Used by the Dagster
    aggregation asset to distinguish first-run backfill (wide
    lookback window) from routine weekly refreshes (narrow window).
    Pass \`countryLocationId\` (an admin-0 location id) to scope the
    check to ONE country, so a newly-onboarded country's first run
    uses the initial window even after other countries are established
    — the four-tier walk always produces yearly/all-time buckets AT the
    country location, so an A0 row is the per-country signal. Any
    authenticated content reader - a cheap existence check."""
    hasAggregatedDatapoints(schemaVersion: String!, countryLocationId: String): Boolean!

    """Aggregated datapoints for a (window × window_kind × location)
    scope. Cache-first: returns the pre-computed snapshot when one
    is current (\`validTo IS NULL\` or covers the \`asOf\` timestamp);
    otherwise assembles the bucket on-demand from \`report_datapoints\`
    and returns it with \`onDemand = true\`. Returns null when no
    contributing reports exist in scope."""
    aggregatedDatapoint(
      """Null = country-wide roll-up (yearly / all-time tiers)."""
      locationId: String
      windowStart: DateTime!
      windowEnd: DateTime!
      windowKind: String!
      """Defaults to the currently-configured pipeline schema version."""
      schemaVersion: String
      """Historical snapshot lookup - return the version that was current
      at this timestamp. Defaults to \`now\`."""
      asOf: DateTime
    ): AggregatedDatapoint

    # ─── Webhooks (platform admin only) ────────────────────────────────
    """All webhook subscriptions, newest first."""
    webhookSubscriptions: [WebhookSubscription!]!
    """One subscription by ID, or null if not found."""
    webhookSubscription(id: String!): WebhookSubscription
    """Recent delivery attempts for a subscription, newest first."""
    webhookDeliveries(subscriptionId: String!, limit: Int = 50): [WebhookDelivery!]!

    # ─── Alert Webhooks (team-scoped clear_alert) ──────────────────────
    """A team's clear_alert webhook subscriptions. Caller must be a team
    admin, org admin, or platform admin for the team. Secrets are scrubbed."""
    teamAlertWebhooks(teamId: String!): [WebhookSubscription!]!

    # ─── Ground intel staging tier (admin, ERM or team admin) ──
    """All ground sources (per-source policy records), newest first."""
    groundSources: [GroundSource!]!

    """Review queue: ground threads, newest first. Filter by source and/or
    review state ("unverified" | "approved_private" | "approved_public" |
    "rejected")."""
    groundThreads(
      groundSourceId: String
      reviewState: String
      limit: Int = 100
      offset: Int = 0
    ): [GroundThread!]!

    """One ground thread with its messages, or null if not found."""
    groundThread(id: String!): GroundThread

    """Staged messages, oldest first. Filter by source and/or thread."""
    groundMessages(
      groundSourceId: String
      threadId: String
      limit: Int = 200
      offset: Int = 0
    ): [GroundMessage!]!

    """PIPELINE CONTRACT (admin/pipeline only): a source's staged
    messages, oldest first, projected for the classification/threading
    worker — no private-tier sender identity. By default returns ALL
    messages (classified and not) so one query powers both labelling and
    thread assembly (clustering staged Signals into threads). Drains
    pass \`unclassifiedOnly\` / \`awaitingTranscript\` to read only their
    work queue — the default window is the oldest \`limit\` messages and
    stops advancing once those are all done."""
    groundMessagesForClassification(
      groundSourceId: String!
      limit: Int = 500
      """Only messages with no classification yet — the enrichment
      drain's queue. Excludes messages marked failed for enrichment, and
      voice notes marked failed for transcription (they have no content to
      enrich until a retry transcribes them)."""
      unclassifiedOnly: Boolean = false
      """Only hotline voice notes with no transcript yet — the
      transcription drain's queue. Excludes messages marked failed for
      transcription."""
      awaitingTranscript: Boolean = false
    ): [GroundMessageForClassification!]!

    """PIPELINE CONTRACT (admin/pipeline only): threading context for the
    classification worker — a source's existing threads, oldest first,
    so late corrections/retractions can target an existing thread via
    GroundThreadUpsertInput.threadId. \`states\` filters on
    lifecycleState ("reported" | "updated" | "confirmed" | "corrected" |
    "retracted"); omitted/empty returns all. The worker selects
    {id, title, lifecycleState, reviewState, messageIds} — no message
    content, no sender identity."""
    groundThreadsForSource(
      groundSourceId: String!
      states: [String!]
    ): [GroundThread]

    """PIPELINE CONTRACT (admin/pipeline only): active source ids for a
    given kind, minimal projection (no consent/policy fields) — used by
    the hotline enrichment job to enumerate sources to drain."""
    pipelineGroundSourceIds(kind: String, isActive: Boolean = true): [String!]!

    """PIPELINE CONTRACT (admin/pipeline only): the translate drain's
    canonical fetch for a queued groundMessage translation — text and
    detected language, no sender identity. Null if the message is gone."""
    groundMessageForTranslation(id: String!): GroundMessageForTranslation

    # ─── Tasks (ADR-0010) ──────────────────────────────────────────────────
    """One Task by id, or null. Any authenticated content reader; the
    Task's status follows its Event's visibility. \`lastError\` is visible
    to the requester and platform admins only."""
    task(id: String!): Task

    """Enrichment Tasks about an Event, newest first. Same gate as
    \`task\`."""
    eventTasks(eventId: String!): [Task!]!

    """The caller's own requests: Tasks they asked for, across every Event,
    newest first — "what happened to the thing I asked for". Always scoped
    to the signed-in requester; \`status\` narrows it. \`lastError\` is
    present (the caller is the requester). Any approved content reader
    except the worker role, which requests nothing."""
    myTasks(status: TaskStatus, limit: Int = 50, offset: Int = 0): [Task!]!

    """History: the whole ImpactPriors Workers proposed for an Event in
    V1–V3, newest first. Nothing creates them any more (the ImpactPrior is
    computed, see \`Event.computedImpactPriors\`) and none can be decided.
    An \`accepted\` one follows the Event's visibility; a \`proposed\` one
    is visible to its requester and to deciders (admins, and the Task team's
    analysts and team admins); a
    \`rejected\` one to deciders only."""
    eventImpactPriors(eventId: String!): [ImpactPrior!]!

    """The Inbox's per-case Review items (V4): CaseProposals in one state
    across every Event, newest first — \`proposed\` by default. Platform
    admins (every team), and team analysts and team admins (their own teams'
    Tasks only), so the list is exactly what the caller may decide."""
    caseProposals(state: CaseProposalState = proposed, limit: Int = 50, offset: Int = 0): [CaseProposal!]!

    """Web cases proposed for an Event, newest first. Same visibility as
    \`Event.caseProposals\`."""
    eventCaseProposals(eventId: String!): [CaseProposal!]!

    """Source URLs already rejected for an Event: a web Worker reads this
    before searching and never proposes one again. The worker role,
    platform admins and analysts."""
    rejectedCaseUrls(eventId: String!): [String!]!
  }

  # ─── Briefs (platform admin only) ────────────────────────────────────
  extend type Query {
    """Briefs, newest first. Platform admins only."""
    briefs(limit: Int = 50, offset: Int = 0): [Brief!]!

    """One Brief, or null. Platform admins only."""
    brief(id: String!): Brief

    """Every Recipient list, by name. Platform admins only."""
    recipientLists: [RecipientList!]!

    """What the automatic daily Alert Digest would send for a Brief's area
    and window: each published Alert it would include, newest first, with
    how many daily subscribers it would reach. Alerts no subscriber matches
    are left out. Reads only: nothing is written or sent. Works on sent
    Briefs too, against today's subscriptions. Platform admins only."""
    briefDigestPreview(briefId: String!): [DigestPreviewRow!]!
  }
`;
