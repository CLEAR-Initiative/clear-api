import { gql } from "graphql-tag";

export const mutationTypeDef = gql`
  type Mutation {
    # ─── Product analytics (activity log) ─────────────────────────────────────
    """Record that you finished onboarding (\`user.onboarding_completed\`).
    Best-effort: returns true even if the log write fails. Any signed-in user."""
    recordOnboardingCompleted: Boolean!

    """Record that you exported an analysis report
    (\`analysis.report_exported\`). The log row holds the analysis id and its
    frame (locations, event types, need sectors, window), never content.
    Best-effort: returns true even if the log write fails. Any signed-in user."""
    recordReportExported(analysisId: String!): Boolean!

    # ─── API Keys ──────────────────────────────────────────────────────────────
    """Create a new API key for the authenticated user."""
    createApiKey(input: CreateApiKeyInput!): CreateApiKeyPayload!

    """Open one data source's Signals to an API-only developer. Admin only.
    Idempotent: re-granting an existing pair returns the existing row."""
    grantApiSignalSource(userId: String!, dataSourceId: String!, reason: String): ApiSignalSourceGrant!

    """Close one data source for an API-only developer. Admin only.
    Returns false when no such grant existed."""
    revokeApiSignalSource(userId: String!, dataSourceId: String!): Boolean!

    """Revoke an API key by ID. Only the key owner or an admin can revoke."""
    revokeApiKey(id: String!): ApiKey!

    # ─── Agent Conversations ───────────────────────────────────────────────────
    # Written only by the CLEAR Agent in clear-mvp: each call needs the owner's
    # session AND the agent service key in X-Clear-Agent-Key.
    """Create one of your Conversations with the CLEAR Agent's thread id, or
    update its title or metadata. FORBIDDEN if the id belongs to another user.
    CLEAR Agent only (the owner's session plus the agent key)."""
    upsertConversation(input: UpsertConversationInput!): Conversation!

    """Create or replace messages in one of your Conversations, matched by id
    (at most 200 per call). Only the owner's Conversations, admins included,
    and CLEAR Agent only (the owner's session plus the agent key). An Answer
    whose usage is recorded can't change. Returns the messages in input order."""
    upsertConversationMessages(
      conversationId: String!
      messages: [ConversationMessageInput!]!
    ): [ConversationMessage!]!

    """Create or update your CLEAR Agent working memory. CLEAR Agent only (your
    session plus the agent key)."""
    saveAgentWorkingMemory(input: SaveAgentWorkingMemoryInput!): AgentWorkingMemory!

    """Record what a CLEAR Agent turn used (model, tokens, cost, latency) on
    its Answer, an \`assistant\` message in one of your Conversations. The
    cost counts toward your daily Agent budget. Write-once: FORBIDDEN if the
    turn's usage is already recorded. Owner only, CLEAR Agent only (the
    owner's session plus the agent key)."""
    recordConversationTurnUsage(
      messageId: String!
      usage: ConversationTurnUsageInput!
    ): ConversationMessage!

    # ─── Public Event Share Links ──────────────────────────────────────────────
    """
    Mint a Redis-backed share token for an event. The snapshot of the
    event's safe-to-share fields is stored under a key derived from
    the eventId + token and lives for \`ttlDays\` days (default 30, max
    90). Anyone who has the resulting URL can read the snapshot via
    the \`publicEvent(eventId, token)\` query. Caller must be able to
    read the event normally (admin / member); pending users
    are blocked.
    """
    createPublicEventLink(input: CreatePublicEventLinkInput!): CreatePublicEventLinkResult!

    """
    Invalidate a public share token by deleting the cached snapshot.
    Idempotent — revoking a missing key returns true. Caller must be
    an approved user; ownership of the original link is not checked
    because the link is by definition unauthenticated and the only
    state to delete is the cache entry itself.
    """
    revokePublicEventLink(eventId: String!, token: String!): Boolean!

    # ─── Dev User Provisioning ─────────────────────────────────────────────────
    """
    Provision a developer account from an approved waitlist application.
    Creates the user, mints an initial API key (no expiry), issues a
    long-lived set-password verification token, and sends the welcome
    email. Requires global \`admin\`. The CRM write-back is the caller's
    responsibility.
    """
    createDevUser(input: CreateDevUserInput!): CreateDevUserResult!

    """
    Revoke every active API key for a dev user and issue a fresh one.
    Notifies the user by email. Requires global \`admin\`.
    """
    rotateDevUserApiKey(userId: String!): RotateDevUserApiKeyResult!

    """
    Approve a self-signed-up user. Flips their role from \`pending\`
    to \`member\` (granting read access to signals / events / alerts /
    crises) and emails them that they are approved. When a CRM is
    configured, also moves their contact into the approved collection.
    The role flip is authoritative; the email and CRM sync are
    best-effort and report back on the result. Requires global \`admin\`.
    """
    approveUser(userId: String!): ApproveUserResult!

    """
    Set a user's global platform role (\`member\` or \`admin\`;
    \`analyst\` is now a team role). Does not approve pending users — call
    \`approveUser\` first. Requires global \`admin\`. Cannot demote yourself or the
    last remaining admin. This is the product write path for the
    Users-tab dropdown on the operator app; the Developer Portal
    HTML form hits the same service via POST
    \`/portal/admin/users/role\`.
    """
    updateUserRole(userId: String!, role: GlobalRole!): User!

    # ─── Auth ──────────────────────────────────────────────────────────────────
    """Request an email verification link for the authenticated user.

    \`frontendBaseUrl\` sets the host of the verification link (trusted as
    given for this authenticated call; defaults to \`FRONTEND_URL\`).
    \`senderEmail\`/\`senderName\` set Reply-To and the From display name."""
    requestEmailVerification(
      frontendBaseUrl: String
      senderEmail: String
      senderName: String
    ): Boolean!

    """Verify email using a token from the verification link."""
    verifyEmail(token: String!): Boolean!

    # ─── User ──────────────────────────────────────────────────────────────────
    """Update the authenticated user's profile and notification preferences."""
    updateProfile(input: UpdateProfileInput!): User!

    # ─── Alerts ────────────────────────────────────────────────────────────────
    """Create an alert from an event, notifying subscribers. Returns \`null\`
    (no error) when the event's types are all NRC-irrelevant, so the
    pipeline can skip it without a thrown error / GlitchTip alert."""
    createAlert(input: CreateAlertInput!): Alert

    """Update an existing alert."""
    updateAlert(id: String!, input: UpdateAlertInput!): Alert!

    """Delete an alert."""
    deleteAlert(id: String!): Boolean!

    """Archive published alerts whose event.lastSignalCreatedAt is older than
    olderThanDays (default: 14). Sets alerts.status to 'archived'. Admin or
    pipeline only. Returns the number of rows affected."""
    archiveStaleAlerts(olderThanDays: Int): ArchiveStaleAlertsResult!

    # ─── Signals ───────────────────────────────────────────────────────────────
    """Create a signal from a data source."""
    createSignal(input: CreateSignalInput!): Signal!

    """Mark signals done for the Dagster drain, after classify→group→alert or
    after recomputing a changed signal's events. Sets status (PROCESSED, or
    FAILED) and processedAt. Pass exactly one of \`ids\` (unconditional) or
    \`items\` (compare-and-set: a row is updated only if its revision still
    matches). Returns rows updated. Idempotent. Admin/pipeline only.

    Each marked Signal a pipeline brought in also gets one row in the location
    Outcome log (ADR-0020): the location it has now, at the new processedAt.
    \`runKind\` says which kind of run this is (default LIVE); a Signal that a
    run already finished is recorded as REPLAY whatever is sent.
    \`pipelineVersion\` is the clear-pipeline git SHA and \`runId\` the Dagster
    run id."""
    markSignalsProcessed(
      ids: [String!]
      items: [SignalRevisionInput!]
      status: SignalStatus
      runKind: LocationRunKind
      pipelineVersion: String
      runId: String
    ): Int!

    """Put signals back in the Dagster drain queue for a backfill: sets status
    NEW and clears processedAt, so the next drain re-classifies and re-groups
    them. Only signals with no event link are requeued - a linked signal would
    be grouped a second time - so delete or unlink their events first. At most
    500 ids per call. Returns rows requeued. Admin only."""
    requeueSignals(ids: [String!]!): Int!

    """Create a manual signal from a field officer, partner, or government source.
    Persists the signal and sends it to the pipeline for event grouping and auto-escalation."""
    createManualSignal(input: CreateManualSignalInput!): Signal!

    """Update a signal's severity score."""
    updateSignalSeverity(id: String!, severity: Int!): Signal!

    """Record the glide code the pipeline grouped a signal with, so an event
    recompute can reproduce grouping's per-signal stats fallback. Idempotent
    (overwrites). Admin/pipeline only."""
    setSignalGlideCode(id: String!, glideCode: String!): Signal!

    """Attach the clear-pipeline geoparser's result to an existing signal.
    Used for the manual-signal flow, where the signal is created via
    createManualSignal before the pipeline has a chance to run the geoparser.
    Stores the structured candidate verbatim; does not change locationId.
    Admin/pipeline only."""
    updateSignalGeoparsedData(id: String!, geoparsedData: JSON!): Signal!

    """Set (or replace) an existing signal's generalLocation. Used by
    pipeline paths that place a signal after it was created: manual signals
    whose author picked no location, and push feeds (e.g. sudan-war-x) that
    arrive with text only. The location is an admin area matched from the
    text, or an L4 from findOrCreateLandmarkL4, so downstream event grouping
    can key on its admin-2 district instead of creating an isolated event.
    Admin/pipeline only.

    The drain marks the Signal afterwards, and that mark writes the location
    Outcome (ADR-0020). A replay job that moves a Signal without the drain
    passes \`runKind: REPLAY\`: the move then writes a REPLAY Outcome itself,
    with \`pipelineVersion\` (the clear-pipeline git SHA) and \`runId\`."""
    updateSignalLocation(
      id: String!
      locationId: String!
      runKind: LocationRunKind
      pipelineVersion: String
      runId: String
    ): Signal!

    """Store the other sites of a signal: the places its text names besides
    its primary location (ADR-0025). Replaces the signal's whole set, so a
    replay gives the same set and an empty list clears it. A site equal to a
    location the signal shows (general, origin, destination) is dropped; a
    repeated location keeps its first name.
    Does not change the primary location, the origin or the destination.
    Admin/pipeline only."""
    setSignalOtherSites(signalId: String!, sites: [SignalSiteInput!]!): Signal!

    """Apply an in-place change to a signal, identified by \`id\` or by
    (\`sourceId\`, \`externalId\`). Content is written when contentHash differs,
    \`retracted\` when the flag differs; either bumps \`revision\`, stamps
    lastRevisedAt and moves a grouped signal to NEEDS_RECOMPUTE. A changed
    \`rawS3Key\` alone is metadata-only; a no-op re-send is ignored. Admin/pipeline only."""
    updateSignalContent(input: UpdateSignalContentInput!): Signal!

    """Delete a signal."""
    deleteSignal(id: String!): Boolean!

    """Overwrite an event's aggregates with values recomputed from scratch from
    its live (non-retracted) member signals. Absent fields are left unchanged;
    explicit nulls clear them. \`members\` is the (id, revision) snapshot the
    values were computed from; if the live members differ, nothing is written
    and the call fails with STALE_EVENT_MEMBERS (a newer recompute supersedes
    it; do not retry).
    \`runKind\`, \`pipelineVersion\` and \`runId\` name the run, for the Event
    facts log (ADR-0021): a call with an API key writes the Event's onset,
    first Signal date and places as this run left them.
    Admin/pipeline only."""
    setEventAggregates(
      id: String!
      input: EventAggregatesInput!
      members: [SignalRevisionInput!]!
      runKind: LocationRunKind
      pipelineVersion: String
      runId: String
    ): Event!

    """File a Location challenge on a Signal for a team, with an optional
    corrected point. Auth: an analyst on that team, or a platform admin; the
    Signal must be within the team's area. Supersedes the Signal's open
    challenge, if any. Never changes the Signal: a decision does."""
    submitSignalLocationChallenge(input: SubmitSignalLocationChallengeInput!): SignalLocationChallenge!

    """File a Location challenge from the pipeline, with origin PIPELINE. The
    Signal stays at the point its source sent, and the proposed point is the
    place its text names in another state (D-0283). It goes to the team whose
    area holds the proposed point (the most specific area wins), or to no
    team when none does: a platform admin decides those (D-0295). When the
    Signal already has an open challenge, that one is returned unchanged and
    nothing is filed. Never changes the Signal: a decision does. Auth: admin
    or pipeline."""
    fileSignalLocationChallengeFromPipeline(
      input: FileSignalLocationChallengeFromPipelineInput!
    ): SignalLocationChallenge!

    """Decide an open Location challenge. Auth: the team_admin of the team it
    was filed for, or a platform admin, including whoever filed it. ACCEPT
    writes the proposed point onto the Signal; CORRECT writes \`point\`
    instead; DECLINE leaves the Signal as it is. A written point becomes the
    Signal's general location (a reused or new level-4 point under the admin
    area containing it; origin and destination are cleared, countries follow),
    and later source revisions keep it. Writing needs the point inside the
    areas CLEAR covers and, unless a platform admin decides, within the team's
    area. A challenge a person filed also needs the Signal still within the
    team's area; a pipeline challenge does not, since it goes to the team of
    the proposed place while the Signal sits at its source point in another
    state (D-0283). CONFLICT when the challenge is no longer open."""
    decideSignalLocationChallenge(
      """The challenge to decide."""
      id: String!
      """ACCEPT, CORRECT or DECLINE."""
      decision: SignalLocationChallengeDecision!
      """The point to write: required with CORRECT, refused otherwise."""
      point: LocationChallengePointInput
    ): SignalLocationChallenge!

    """Record a place name that geocoding could not place inside a Signal's
    area (ADR-0019). Creates the queue row for (country, normalised spelling,
    state), or adds the Signal to the row that exists. A Signal counts once
    per row, so a re-run changes nothing. The row's status never changes
    here: a row marked not a place stays closed and only its count and dates
    move. Auth: admin or pipeline."""
    recordUnresolvedPlaceName(input: RecordUnresolvedPlaceNameInput!): UnresolvedPlaceName!

    """Resolve a row of the unresolved place-name queue (ADR-0019). A location
    answer (LOCATION, GEONAMES or POINT) writes a place alias for the spelling
    in the row's state, closes the row as RESOLVED and moves the waiting
    Signals to the alias location. A Signal moves only when the alias location
    is inside its current location and no person corrected it. NOT_A_PLACE and
    AMBIGUOUS close the row with no alias. Auth: a platform admin, or a team
    admin when the row is inside their team's area; a team admin must place
    the answer inside the row's state. CONFLICT when the row is already
    resolved or marked not a place, or when the spelling has an alias."""
    resolveUnresolvedPlaceName(
      """The queue row."""
      id: String!
      resolution: UnresolvedPlaceNameResolutionInput!
      """Why, at most 2000 characters. Kept on the row and on the alias."""
      note: String
      """With a POINT answer only: the place proposal whose point this is
      (\`UnresolvedPlaceName.research.proposal\`). The proposal then records
      the decider and the time. The point must be the proposal's own; send a
      corrected point without it."""
      proposalId: String
    ): UnresolvedPlaceName!

    """Request place research for one row of the unresolved place-name queue
    (ADR-0010, ADR-0019): a Task of kind \`place_name.locate.web\` whose
    subject is the row. A Worker researches the name and completes the Task
    with a place proposal, which \`UnresolvedPlaceName.research\` returns.
    The Worker never resolves the name. The row must be OPEN or AMBIGUOUS
    (CONFLICT otherwise). A row has one open Task: a request while one is
    PENDING or LEASED returns it and creates nothing. The per-requester daily
    cap of \`requestEventEnrichment\` counts these requests too (FORBIDDEN
    \`DAILY_CAP\`). Auth: a platform admin, or a team admin when the row is
    inside their team's area."""
    requestPlaceNameResearch(
      """The queue row."""
      id: String!
    ): Task!

    """Add a place alias by hand (source MANUAL), to an existing location or
    to a new point. It also resolves the open queue rows with the same
    spelling in its scope, and moves their waiting Signals. Auth: a platform
    admin, or a team admin for a scope inside their team's area; a
    country-wide alias needs a platform admin. CONFLICT when the scope already
    has an alias for the spelling."""
    createPlaceAlias(input: CreatePlaceAliasInput!): PlaceAlias!

    """Change a place alias's target, scope or note. Signals it moved before
    stay where they are: the change applies to new Signals. Auth as
    createPlaceAlias, for the alias's scope and for the new one."""
    updatePlaceAlias(id: String!, input: UpdatePlaceAliasInput!): PlaceAlias!

    """Delete a place alias. Signals it moved stay where they are. The queue
    row it came from goes back to OPEN. Auth as createPlaceAlias. Returns
    true."""
    deletePlaceAlias(id: String!): Boolean!

    # ─── Events ────────────────────────────────────────────────────────────────
    """Create a new event from signals."""
    createEvent(input: CreateEventInput!): Event!

    """Update an existing event."""
    updateEvent(id: String!, input: UpdateEventInput!): Event!

    """Delete an event."""
    deleteEvent(id: String!): Boolean!

    """Escalate an event: creates an alert (published) and records the user escalation.
    If the event already has a published alert, just records the user escalation.
    teamId (optional) admits any team member on that team even without a
    global admin role — purely an authorisation hint, not stored on the
    event."""
    escalateEvent(eventId: String!, userId: String!, teamId: String): EventEscalation!

    # ─── Data Sources ──────────────────────────────────────────────────────────
    """Create a new data source."""
    createDataSource(input: CreateDataSourceInput!): DataSource!

    """Update an existing data source."""
    updateDataSource(id: String!, input: UpdateDataSourceInput!): DataSource!

    """Delete a data source."""
    deleteDataSource(id: String!): Boolean!

    """Record a change that should move a metric, as a marker on the /metrics
    charts (ADR-0016). Admin only; logged as \`metric_annotation.create\`.
    Refuses an empty label, a non-http link, no metric or an unknown one with
    BAD_USER_INPUT."""
    createMetricAnnotation(input: CreateMetricAnnotationInput!): MetricAnnotation!

    """Remove a metric annotation. Admin only; logged as
    \`metric_annotation.delete\`. NOT_FOUND when there is none with that id."""
    deleteMetricAnnotation(id: ID!): Boolean!

    """Idempotently resolve an organisation/source name to a data_sources id,
    creating an ungraded row if none matches (admin/pipeline only). Matching order:
    exact name/synonym → infoUrl (when homepage given) → pg_trgm fuzzy (>= minSimilarity,
    default 0.6) → create. On a URL/fuzzy hit the incoming name is appended as a synonym so
    future lookups hit exactly. Returns the resolved data_sources id.
    When markTrusted is true the resolved source is graded at the maximum
    reliability (4) — used for the publisher of a human-uploaded document, which
    is trusted by virtue of a team member deliberately uploading it. This
    overwrites any existing grade. See clear-pipeline ADR-0004."""
    resolveDataSource(name: String!, homepage: String, minSimilarity: Float, markTrusted: Boolean): String!

    # ─── Locations ─────────────────────────────────────────────────────────────
    """Create a new location."""
    createLocation(input: CreateLocationInput!): Location!

    """Idempotently resolve a level-0 Country location by exact name, creating it
    with a bounding-box MULTIPOLYGON geometry if absent (admin/pipeline only).
    bbox is [minLng, minLat, maxLng, maxLat]. Returns the (found or created)
    Country — doubles as the pipeline's name→id resolution."""
    ensureCountryLocation(name: String!, bbox: [Float!]!): Location!

    """Update an existing location."""
    updateLocation(id: String!, input: UpdateLocationInput!): Location!

    """Delete a location."""
    deleteLocation(id: String!): Boolean!

    """Replace a location's geometry with the given GeoJSON (admin/pipeline only)."""
    updateLocationGeometry(id: String!, geometry: GeoJSON!): Location!

    """Set a location's cached population (admin/pipeline only)."""
    updateLocationPopulation(id: String!, population: String!): Location!

    """Set a crisis's populationAffected + populationInArea (admin/pipeline only)."""
    updateCrisisPopulation(id: String!, input: UpdateCrisisPopulationInput!): Crisis!

    """Create or update a location's metadata entry for a given type (admin/pipeline only).
    Upsert keyed by (locationId, type)."""
    upsertLocationMetadata(input: UpsertLocationMetadataInput!): LocationMetadata!

    """Bulk-upsert multiple (locationId, type, data) rows in a single call (admin/pipeline only).
    Returns the current row for each input. Rows whose locationId doesn't exist are
    skipped silently. Idempotent: an input whose blob is identical to the currently-open
    row is left untouched (no new history version), so re-running an ingest with unchanged
    data is a no-op."""
    upsertLocationMetadataBatch(inputs: [UpsertLocationMetadataInput!]!): [LocationMetadata!]!

    """Delete a location's metadata entry for a given type (admin only)."""
    deleteLocationMetadata(locationId: String!, type: String!): Boolean!

    """Find an existing level-4 location matching a geoparsed candidate, or
    create one. Used by the clear-pipeline geoparser to promote a landmark
    hit (e.g., "Nyala Airport") into a reusable A4 instead of letting the
    resolver invent a fresh point-location for every signal. When sourceLat
    and sourceLng are provided, the resolver verifies that the candidate's
    containing A2 matches the source coord's containing A2 — on mismatch it
    aborts with abortedReason="different_a2" so the caller can fall back to
    source coords. Without source coords no check is made: the text-only
    signal path checks the point lies inside the admin area it matched from
    the text before calling. Admin/pipeline only."""
    findOrCreateLandmarkL4(input: FindOrCreateLandmarkL4Input!): FindOrCreateLandmarkL4Result!

    # ─── Geocoder cache ──────────────────────────────────────────────────────
    """Upsert a Nominatim geocoder cache entry (admin/pipeline only).
    Replaces any existing row with the same queryHash, resetting the TTL."""
    upsertNominatimCache(input: UpsertNominatimCacheInput!): NominatimCacheEntry!

    # ─── Feature flags ─────────────────────────────────────────────────────────
    """Set the enabled state of a feature flag, identified by its string key.
    Upserts the row so the same call works whether the key is already present.
    Admin only — toggling features is an org-wide change, not a per-user
    preference. Returns the persisted flag so callers can update local state
    without an extra round-trip."""
    setFeatureFlag(key: String!, enabled: Boolean!): FeatureFlag!

    # ─── Notifications ─────────────────────────────────────────────────────────
    """Create a notification for a user."""
    createNotification(input: CreateNotificationInput!): Notification!

    """Create notifications for multiple users at once. Returns the count of notifications created."""
    createBulkNotifications(input: CreateBulkNotificationsInput!): Int!

    """Notify all subscribers of a single alert (immediate frequency). Matches on event types and locations."""
    notifyAlertSubscribers(input: AlertNotifyInput!): Int!

    """Send a digest notification for multiple alerts to subscribers of the given frequency (daily/weekly/monthly)."""
    notifyAlertDigest(input: AlertDigestInput!): Int!

    """Send the alert emails \`createAlert\` queued, deciding per recipient whether
    they go out individually or as one digest. Admin or pipeline only.

    \`createAlert\` queues an email per matching subscriber rather than sending it,
    so that this call — driven by a Dagster schedule — can see a recipient's whole
    load for the window and roll it up. A recipient with more than
    \`ALERT_EMAIL_DIGEST_THRESHOLD\` alerts raised inside
    \`ALERT_EMAIL_WINDOW_MINUTES\` gets one digest covering everything still
    pending for them; at or below it, one email per alert as before.

    Delivery is AT-LEAST-ONCE, not exactly-once. A queued alert is marked sent
    only once the provider accepts the message covering it, so a refused or
    failed send is retried rather than dropped. But the send happens before the
    mark: a run that stops after the provider accepted a message and before the
    mark commits leaves that row queued, and a later run sends it again. No
    provider here takes a deduplication key, so nothing suppresses that
    duplicate. Overlapping runs do not duplicate — rows are claimed first — and
    the residual window is a crash, which is traded deliberately against the
    alternative of marking sent first and losing email silently.

    \`digestThreshold\`, \`windowMinutes\` and \`maxRecipients\` override the
    environment defaults — intended for testing and for throttling an incident,
    not for routine use."""
    flushAlertEmails(
      digestThreshold: Int
      windowMinutes: Int
      maxRecipients: Int
    ): FlushAlertEmailsResult!

    """Delete a notification."""
    deleteNotification(id: String!): Boolean!

    """Mark a notification as read."""
    markNotificationRead(id: String!): Notification!

    """Mark all notifications as read for the authenticated user."""
    markAllNotificationsRead: Boolean!

    # ─── Feedback ──────────────────────────────────────────────────────────────
    """Add feedback (rating + optional text) to a signal or event."""
    addFeedback(input: AddFeedbackInput!): UserFeedback!

    """Delete your own feedback."""
    deleteFeedback(id: String!): Boolean!

    # ─── Comments ─────────────────────────────────────────────────────────────
    """Add a comment to a signal or event."""
    addComment(input: AddCommentInput!): UserComment!

    """Reply to an existing comment."""
    replyToComment(input: ReplyToCommentInput!): UserComment!

    """Delete your own comment."""
    deleteComment(id: String!): Boolean!

    """Tag users in a comment."""
    tagUsersInComment(commentId: String!, userIds: [String!]!): UserComment!

    # ─── Organisations ─────────────────────────────────────────────────────────
    """Create a new organisation. The creator becomes the first org_admin."""
    createOrganisation(input: CreateOrganisationInput!): Organisation!

    """Update an existing organisation. Requires org_admin (or platform admin)."""
    updateOrganisation(id: String!, input: UpdateOrganisationInput!): Organisation!

    """Add a member to an organisation."""
    addOrgMember(orgId: String!, userId: String!, role: OrgMemberRole): OrgMember!

    """Remove a member from an organisation."""
    removeOrgMember(orgId: String!, userId: String!): Boolean!

    """Change a member's role within an organisation. Requires the caller to be
    a platform admin or an org_admin of the target organisation."""
    updateOrgMemberRole(orgId: String!, userId: String!, role: OrgMemberRole!): OrgMember!

    """Delete an organisation and all its teams, members, and invitations. Requires global admin."""
    deleteOrganisation(id: String!): Boolean!

    # ─── Teams ─────────────────────────────────────────────────────────────────
    """Create a new team within an organisation. Requires org_admin (or platform admin)."""
    createTeam(input: CreateTeamInput!): Team!

    """Update an existing team."""
    updateTeam(id: String!, input: UpdateTeamInput!): Team!

    """Delete a team."""
    deleteTeam(id: String!): Boolean!

    """
    Add an organisation member to a team. Emails them that they were added,
    unless they added themselves.
    """
    addTeamMember(teamId: String!, userId: String!, role: TeamMemberRole): TeamMember!

    """Remove a member from a team."""
    removeTeamMember(teamId: String!, userId: String!): Boolean!

    """Update a team member's role."""
    updateTeamMemberRole(teamId: String!, userId: String!, role: TeamMemberRole!): TeamMember!

    """Set the locations a team is scoped to. Replaces all existing locations."""
    setTeamLocations(teamId: String!, locationIds: [String!]!): Team!

    """Set the authenticated user's default team (for frontend convenience)."""
    setDefaultTeam(teamId: String!): Team!

    # ─── Invitations ──────────────────────────────────────────────────────────
    """Invite a user to an organisation and one or more of its teams. Sends an
    invite email; an existing org member is added to the teams at once. Org
    admins may invite with any org role. A team admin may invite with the
    member org role into teams they are team admin of."""
    inviteUser(input: InviteUserInput!): Invitation!

    """Accept an invitation. Creates user account if new, adds to org and team."""
    acceptInvite(input: AcceptInviteInput!): Boolean!

    """Cancel a pending invitation."""
    cancelInvite(id: String!): Boolean!

    """Resend an invitation email (resets expiry to 7 days). The optional
    sender/frontend arguments brand the email and link the same way as
    inviteUser; trusted as given for this authenticated call."""
    resendInvite(
      id: String!
      frontendBaseUrl: String
      senderEmail: String
      senderName: String
    ): Invitation!

    # ─── Password Reset ──────────────────────────────────────────────────────
    """Request a password reset email (public, always returns true).

    \`frontendBaseUrl\` sets the host of the reset link. Because this mutation
    is unauthenticated, that override is honoured only when its origin is in
    the operator's \`ALLOWED_FRONTEND_ORIGINS\` allowlist; otherwise it falls
    back to \`FRONTEND_URL\` (a token-bearing link can never be pointed at an
    arbitrary host). \`senderEmail\`/\`senderName\` set Reply-To and the From
    display name."""
    requestPasswordReset(
      email: String!
      frontendBaseUrl: String
      senderEmail: String
      senderName: String
    ): Boolean!

    """Reset password using a token from the reset email."""
    resetPassword(token: String!, newPassword: String!): Boolean!

    # ─── Alert Subscriptions ──────────────────────────────────────────────────
    """Subscribe to alerts for a specific type and location."""
    subscribeToAlerts(input: SubscribeToAlertsInput!): AlertSubscription!

    """Subscribe to alerts for multiple (location × alertType) combinations in a single call.
    Returns the list of created subscriptions. Duplicates are skipped silently."""
    subscribeToAlertsBatch(input: SubscribeToAlertsBatchInput!): [AlertSubscription!]!

    """Update an existing alert subscription (channel, frequency, active)."""
    updateAlertSubscription(id: String!, input: UpdateAlertSubscriptionInput!): AlertSubscription!

    """Unsubscribe - deletes the subscription."""
    unsubscribeFromAlerts(id: String!): Boolean!

    # ─── Crises ────────────────────────────────────────────────────────────────
    """Create a new crisis from a list of event IDs. Links all provided events to the new crisis."""
    createCrisisFromEvents(input: CreateCrisisFromEventsInput!): Crisis!

    """Mark a crisis ENRICHED for the Dagster drain — the enrichment consumer calls
    this once narrative/scenarios/needs-analysis are current. Idempotent. Admin/pipeline only."""
    markCrisisEnriched(id: String!): Crisis!

    """Add an existing event to an existing crisis. Idempotent - returns the existing link if one already exists."""
    addEventToCrisis(crisisId: String!, eventId: String!): EventCrisis!

    """Remove an event from a crisis. Recomputes populationAffected from the
    remaining events and dispatches the enrichment task so title/summary get
    regenerated to reflect the new event set. If the event being removed is
    the LAST event, deletes the crisis entirely and returns null. Otherwise
    returns the updated crisis (title/summary still show pre-removal values
    until the async enrichment task completes)."""
    removeEventFromCrisis(crisisId: String!, eventId: String!): Crisis

    """Edit a crisis's title in place. Any approved user (admin or
    member); a \`pending\` signup or the \`worker\` role is FORBIDDEN. Pass an
    empty string to clear the field."""
    updateCrisisTitle(id: String!, title: String!): Crisis!

    """Edit the human-facing description on a crisis. The crisis's summary
    column stores JSON of the form description+tldr — this mutation updates
    just the description key and preserves any existing tldr bullets (which
    the LLM enrichment task generates). Any approved user (admin or
    member); a \`pending\` signup or the \`worker\` role is FORBIDDEN. Pass an
    empty string to clear the description without disturbing the tldr."""
    updateCrisisDescription(id: String!, description: String!): Crisis!

    """Delete a crisis. Cascades the eventCrises join rows, user feedback,
    and user comments via the FK constraints. Platform admins only."""
    deleteCrisis(id: String!): Boolean!

    """Append S3 keys to a crisis's attachments list. Idempotent — keys
    already present in the list are skipped silently. Returns the updated
    crisis with the new list. Any approved user (admin or
    member); a \`pending\` signup or the \`worker\` role is FORBIDDEN."""
    addCrisisAttachments(id: String!, keys: [String!]!): Crisis!

    """Remove an S3 key from a crisis's attachments list. Does NOT delete
    the underlying S3 object (operators can clean those up separately).
    Returns the updated crisis. Any approved user (admin or
    member); a \`pending\` signup or the \`worker\` role is FORBIDDEN."""
    removeCrisisAttachment(id: String!, key: String!): Crisis!

    """Set the LLM-generated NRC SAF needs analysis inside the crisis's
    needs JSONB. Merges generalSummary and sector keys into the existing
    object so other keys on needs are preserved. Admin/pipeline only."""
    setCrisisNeedsAnalysis(
      id: String!,
      generalSummary: [String!]!,
      sector: JSON!,
    ): Crisis!

    """Upsert one or more per-locale translation rows for an event,
    crisis, or location. The translated data blob mirrors the canonical
    entity's JSON shape per locale. Admin/pipeline only. Clears any matching
    rows from the translation queue (the write is the drain-completion signal)."""
    upsertTranslations(input: UpsertTranslationsInput!): UpsertTranslationsResult!

    """Enqueue an entity for (re)translation at a locale — the durable replacement
    for the lazy-on-read Celery enqueue. Idempotent (one row per entity+locale).
    Admin/pipeline only."""
    enqueueTranslation(entityType: String!, entityId: String!, locale: String!): TranslationQueueItem!

    """Remove an entity/locale from the translation queue (explicit drain
    completion). Returns true when a queued row was removed. upsertTranslations
    clears the queue itself, so this is only for consumers not writing via it.
    Admin/pipeline only."""
    markTranslated(entityType: String!, entityId: String!, locale: String!): Boolean!

    # ─── Knowledge base ────────────────────────────────────────────────────────
    """Replace all knowledgebase rows for \`reportId\` with \`chunks\`.
    Runs inside one transaction — a failed insert rolls back the
    delete so a re-run can retry cleanly. Vector length is validated
    against the pgvector column dimension (1024) on the server;
    mismatched rows are rejected before the write hits Postgres.
    Admin/pipeline only."""
    upsertKnowledgebaseChunks(
      reportId: String!
      reportTitle: String!
      sourceUrl: String!
      s3Key: String!
      publishedAt: DateTime!
      chunks: [KnowledgebaseChunkInput!]!
      """When true, delete only this report's FIGURE chunks before inserting,
      leaving its text chunks intact — the figure→KB sync uses this to attach
      figures to a report whose text was ingested in an earlier run. Every chunk
      must then be a figure chunk (figureS3Key set). Default false = replace all
      chunks for the report (text + figures), the original behaviour."""
      figuresOnly: Boolean = false
      """Team-scoped upload attribution (Cap 1): stored on every chunk of the
      report so a team-scoped read can filter by it. Null for the weekly
      ReliefWeb ingest; set for a team member's manual upload."""
      teamId: ID
      """clear-api user id of the uploader (provenance). Null for weekly ingest."""
      uploadedByUserId: ID
    ): UpsertKnowledgebaseResult!

    """Synthesise, embed, and upsert incident-tier "event cards" into
    \`events_index\` for the given events (ADR-0006) — replace-on-revise,
    keyed by event id. Call this when events are created or revised (from
    the signal→event grouping step, or a periodic catch-up) to keep the
    incident tier of \`searchKnowledgebase\` fresh. Embedding uses the same
    provider+model as the report KB. Admin/pipeline only."""
    syncEventCards(eventIds: [String!]!): SyncEventCardsResult!

    """Replace the \`report_datapoints\` row for \`input.reportId\`.
    Admin / pipeline only. The dagster-quickstart datapoints
    extraction asset is the primary caller; hand-invocation is
    supported for backfills and re-extraction. Idempotent — the row
    is uniquely keyed on \`report_id\`."""
    upsertReportDatapoints(
      input: UpsertReportDatapointsInput!
    ): UpsertReportDatapointsResult!

    """Upsert the analysis module's final numbers for one analysis
    generation (clear-pipeline \`analysis_numbers_extract\`). Keyed on
    \`analysisId\` (one row per generation) — idempotent replace-in-place.
    Admin / pipeline only."""
    upsertAnalysisDatapoints(
      input: UpsertAnalysisDatapointsInput!
    ): UpsertAnalysisDatapointsResult!

    """Insert a fresh situation-analysis snapshot for
    (\`input.countryLocationId\`, \`input.windowStart\`,
    \`input.windowEnd\`) and stamp \`validTo = now()\` on the
    previous current row for the same bucket in the same
    transaction. History rows are preserved. Admin / pipeline only —
    the Dagster \`weekly_situation_analyses\` asset is the primary
    caller."""
    upsertSituationAnalysis(
      input: UpsertSituationAnalysisInput!
    ): UpsertSituationAnalysisResult!

    """Upsert a unified frame-scoped analysis (ADR-0007). The pipeline
    generator's write path: bitemporal supersede-then-insert keyed on the
    frame columns (locationIds / eventTypes / needSectors / windowStart /
    windowEnd), stamping \`validTo\` on the previous current row for the same
    frame in the same transaction. History rows are preserved. Frame arrays are
    canonicalised (sorted + de-duplicated) server-side. Admin / pipeline only."""
    upsertAnalysis(input: UpsertAnalysisInput!): UpsertAnalysisResult!

    """Pipeline: upsert the per-node results of an on-demand node deep-dive — one
    bitemporal row per (frame × taxonomy node × schemaVersion), each superseding
    its own previous current row in one transaction. The frame-scoped sibling of
    \`upsertAnalysis\` at node granularity (analysis-node-deepdive). Admin /
    pipeline only."""
    upsertNodeAnalyses(input: UpsertNodeAnalysesInput!): UpsertNodeAnalysesResult!

    """Pipeline: bump the current analysis row's \`lastSyncedAt\` for a frame
    WITHOUT regenerating (ADR-0008) — used when the drain's gate decides to skip
    (within the 24h floor, or no new evidence). Returns false when no current row
    exists for the frame. Admin / pipeline only."""
    touchAnalysisSynced(frame: AnalysisFrameInput!): Boolean!

    """Create an analysis automation — a subscription that keeps a frame's
    analysis current on a cadence (ADR-0007 §5). Admin, or a team analyst on the owning team."""
    createAnalysisAutomation(input: CreateAnalysisAutomationInput!): AnalysisAutomation!
    """Update an analysis automation's cadence or enabled flag. Admin, or a team analyst on the owning team."""
    updateAnalysisAutomation(id: String!, input: UpdateAnalysisAutomationInput!): AnalysisAutomation!
    """Delete an analysis automation subscription. Admin, or a team analyst on the owning team."""
    deleteAnalysisAutomation(id: String!): Boolean!

    """Enqueue an on-demand analysis for a frame (ADR-0007 §4). Dedupes against
    an existing PENDING request for the same frame. Admin, or a team analyst on the owning team.
    A manual trigger always regenerates: it bypasses both the 24h regeneration floor and the
    new-evidence freshness gate (ADR-0008). The floor still governs scheduled automations."""
    requestAnalysis(input: RequestAnalysisInput!): AnalysisRequest!
    """Pipeline: mark a drained request GENERATED after its analysis was
    upserted. Admin / pipeline only."""
    markAnalysisRequestGenerated(id: String!): AnalysisRequest!
    """Pipeline: record a generation failure on a request (bumps the attempt
    counter). Admin / pipeline only."""
    markAnalysisRequestFailed(id: String!, error: String): AnalysisRequest!

    """Scheduler: stamp lastRunAt + nextRunAt (from each row's cadence) on the
    automations whose frame was just regenerated (ADR-0007 §5) — pass all the
    ids sharing that frame. Returns the count updated. Admin / pipeline only."""
    markAnalysisAutomationsRan(ids: [String!]!): Int!

    """Replace a report's captured infographics (image asset store). Pipeline-only;
    delete-then-insert like \`upsertReportDatapoints\`."""
    upsertReportFigures(
      input: UpsertReportFiguresInput!
    ): UpsertReportFiguresResult!

    """Pre-compute all four aggregation tiers (weekly × A2, monthly × A1,
    yearly × country, all-time × country) for reports whose
    \`reportingPeriodEnd\` falls in \`[from, to]\`. Each computed
    bucket is inserted with \`validFrom = now()\`; the previous
    "current" row for the same bucket key has its \`validTo\` stamped
    in the same transaction. History rows are preserved. Admin /
    pipeline only.

    Pass \`countryLocationId\` (an admin-0 location id) to SCOPE the
    refresh to that country's subtree — only that country's buckets are
    (re)computed (the window's reports are still scanned; the bucket step
    filters to scopes whose admin-0 ancestor is this country). Omit it to
    refresh every country in the window (the original global behaviour).
    The per-country partitioned pipeline passes it so each country's run
    recomputes only its own buckets instead of a redundant global pass.
    An unresolvable id errors rather than silently computing nothing."""
    refreshAggregatedDatapoints(
      from: DateTime!
      to: DateTime!
      schemaVersion: String!
      countryLocationId: String
    ): RefreshAggregatedDatapointsResult!

    """Upload a PDF into the manual-ingest S3 inbox and trigger the
    Dagster \`process_manual_document_job\` to run the extract →
    chunk → enrich → embed → upsert chain against it.

    The report_id is derived from the file's SHA-256 (first 12 chars,
    prefixed \`manual:\`) so re-uploading the same bytes is idempotent
    — Dagster runs but the upsert path replaces the previous version
    in place. To force a fresh row, tweak the file (any byte) or
    switch to a scripted upload that supplies its own report_id.

    Team-scoped (Cap 1): a global admin, or any content-writer member of
    \`teamId\`, may upload — the ingest costs LLM + embedding credits per
    document, so it stays gated, but a team member can now upload on behalf
    of their team rather than it being admin-only. The uploader and (when
    given) the team are attributed onto the Dagster ingest run. Omit
    \`teamId\` only as a global admin; a non-admin must pass a \`teamId\` they
    belong to. When DAGSTER_URL is unset the mutation still stages the PDF in
    S3 but returns a UNKNOWN-status job with no runId — useful for offline dev
    of the upload path."""
    uploadKnowledgebaseDocument(
      file: Upload!
      title: String!
      sourceUrl: String
      publishedAt: DateTime!
      """Optional ISO3 country code (e.g. \`"SDN"\`) the document is about —
      selects the knowledge-base country partition it is ingested into
      (\`kb_downstream_job\`). When omitted, the country is derived from the
      analysis automation's frame (its locations' level-0 ancestor), so a normal
      frame-attached upload needs no explicit value. Required only when there is
      no automation to derive from. Must resolve to a pipeline country."""
      countryIso3: String
      """Team to attribute the upload to. Required for a non-admin uploader
      (must be a team they belong to); optional for a global admin."""
      teamId: ID
      """Optionally attach this upload to an analysis automation. The file is
      ingested into the knowledgebase exactly as a normal upload; in addition
      its name (with the resulting \`reportId\`/\`s3Key\`) is recorded against
      the automation as a document in its reference set. The automation must
      belong to \`teamId\` (or be system-owned and uploaded by an admin)."""
      analysisAutomationId: ID
    ): KnowledgebaseIngestJob!

    # ─── Ground intel staging tier ─────────────────────────────────────
    """Create a ground source — the per-source policy record (consent
    scope, privacy default, reviewer roles, retention) that every ingest
    from a WhatsApp group or hotline is gated on. Admin only; group
    kinds require a complete consent record (consentScope +
    consentRecordedAt + consentRecordedBy)."""
    createGroundSource(input: CreateGroundSourceInput!): GroundSource!

    """Update a source's policy record (admin only, partial). The merged
    row is re-validated — a group-kind source cannot be left without a
    complete consent record, so legacy rows must have consent supplied
    in the same update. transportId is immutable."""
    updateGroundSource(id: String!, input: UpdateGroundSourceInput!): GroundSource!

    """Activate or deactivate a source (admin only). Deactivation is the
    live-capture kill switch: the ingest consent gate rejects every
    payload for an inactive source. Deliberately exempt from
    consent-record validation so an incomplete legacy row can still be
    shut off immediately."""
    setGroundSourceActive(id: String!, isActive: Boolean!): GroundSource!

    """Review a ground thread: decision is "approve_private",
    "approve_public", or "reject". Open to platform admins (any source) and
    to members who are an emergency_response_manager or team_admin, for the
    sources assigned to those teams; a thread from another team's source is
    NOT_FOUND. Transitions follow the V1 state machine —
    notably approved_public is terminal. approve_public also promotes
    the thread into the standard signals graph via createSignal, with
    all sender identity scrubbed.

    \`overrides\` (approve_public only) carries the reviewer's edits into
    the promoted signal. \`rejectReason\` (reject only) is one of "spam",
    "not_report", "unusable", "duplicate"; any other decision clears it.
    Either one sent with the wrong decision is BAD_USER_INPUT."""
    reviewGroundThread(
      id: String!
      decision: String!
      note: String
      rejectReason: String
      overrides: GroundPromotionOverridesInput
    ): GroundThread!

    """PIPELINE CONTRACT (admin/pipeline only): write back
    classifications from the classify_ground_messages worker. Unknown
    messageIds are skipped with a warning. Returns the number of
    messages updated."""
    upsertGroundMessageClassifications(
      inputs: [GroundMessageClassificationInput!]!
    ): Int!

    """PIPELINE CONTRACT (admin/pipeline only): write back transcriptions
    from the ground_transcribe worker. Unknown messageIds are skipped
    with a warning. Returns the number of messages updated."""
    upsertGroundMessageTranscripts(
      inputs: [GroundMessageTranscriptInput!]!
    ): Int!

    """PIPELINE CONTRACT (admin/pipeline only): replace placeholder
    threading with pipeline-built threads (clusters of staged
    Signals). Each input creates a
    thread (or, when \`threadId\` is set, APPENDS to that existing
    thread and updates its lifecycleState + title), re-points its
    messageIds at it, and deletes the placeholder threads that became
    empty. Messages whose current thread has already been human-reviewed
    (or promoted) are NEVER re-threaded, and a promoted \`threadId\`
    target is never mutated (a new thread is created instead) — the
    review gate outranks the pipeline. Returns one thread id per input,
    in order; null where an input had no movable messages (no thread
    created or updated)."""
    upsertGroundThreads(inputs: [GroundThreadUpsertInput!]!): [String]!

    """PIPELINE CONTRACT (admin/pipeline only): write back enrichment
    drafts (title/severity/location/disasterType) from the hotline
    enrichment job. Unknown threadIds are skipped with a warning. Null
    fields on an input leave the existing draft value unchanged. Returns
    the number of threads updated."""
    upsertGroundThreadDrafts(inputs: [GroundThreadDraftInput!]!): Int!

    """PIPELINE CONTRACT (admin/pipeline only): durably mark messages a
    ground drain has given up on (attempts exhausted, or a message that
    can never succeed). A marked message drops out of that stage's queue
    in groundMessagesForClassification until retryGroundMessage clears
    it. A message whose stage already succeeded (classification /
    transcript set) is left unmarked. Unknown messageIds are skipped with
    a warning. Returns the number of messages marked."""
    markGroundMessagesFailed(inputs: [GroundMessageFailureInput!]!): Int!

    """Clear a message's failure marker for one stage (admin), so
    it re-enters that drain's queue on the next pipeline run. No-op when
    the stage isn't marked failed. Returns the message."""
    retryGroundMessage(messageId: String!, stage: GroundPipelineStage!): GroundMessage!

    """Translate one staged message's text into \`locale\` (admin)
    — any supported locale, \`en\` included (the source is the reporter's
    language). Queues it for the pipeline's translate drain and returns the
    current state; poll GroundMessage.translation(locale) while queued.
    Idempotent: a ready translation is returned as is, a queued one keeps
    its place, and a request after the drain gave up queues it again. A
    message with no text is unavailable. The message's own text is never
    changed."""
    requestGroundMessageTranslation(messageId: String!, locale: String!): GroundMessageTranslation!
  }

  # ─── Input Types ───────────────────────────────────────────────────────────

  input SubscribeToAlertsInput {
    locationId: String!
    """Disaster/event type (glideNumber from disaster_types, e.g. 'fl', 'eq')."""
    alertType: String!
    channel: Channel!
    frequency: Frequency!
    """Minimum event severity (1-5) to notify on. Defaults to 1 (all alerts)."""
    minSeverity: Int
  }

  input SubscribeToAlertsBatchInput {
    """One or more location IDs."""
    locationIds: [String!]!
    """One or more disaster/event types (glideNumbers). A subscription is created for every (location × alertType) pair."""
    alertTypes: [String!]!
    channel: Channel!
    frequency: Frequency!
    """Minimum event severity (1-5). Applied to all created subscriptions."""
    minSeverity: Int
  }

  input UpdateAlertSubscriptionInput {
    channel: Channel
    frequency: Frequency
    active: Boolean
    """Minimum event severity (1-5)."""
    minSeverity: Int
  }

  input InviteUserInput {
    email: String!
    organisationId: String!
    """Organisation role: org_admin, member (default: member)."""
    role: String
    """Team assignments — at least one team is required. Each entry grants the
    invitee membership in that team with the given role on acceptance."""
    teams: [TeamAssignmentInput!]!
    """Base URL of the frontend the invite should link into (e.g.
    \`https://app.example.org\`). The accept-invite link is built from it.
    Trusted as given for this authenticated call; defaults to the platform
    \`FRONTEND_URL\` when omitted. May include a path prefix."""
    frontendBaseUrl: String
    """Address replies to the invite email route to (becomes \`Reply-To\`).
    The \`From\` address stays the platform's verified sender."""
    senderEmail: String
    """Display name shown on the invite email's \`From\` header (e.g. the
    inviting organisation's name)."""
    senderName: String
  }

  """One (team, role) assignment passed to inviteUser."""
  input TeamAssignmentInput {
    teamId: String!
    teamRole: TeamMemberRole!
  }

  input AcceptInviteInput {
    token: String!
    name: String!
    password: String!
  }

  input UpdateProfileInput {
    name: String
    phoneNumber: String
    image: String
    enableInAppNotification: Boolean
    enableEmailNotification: Boolean
    enableSMSNotification: Boolean
    """Preferred UI language code (BCP-47 / ISO 639-1, e.g. "en", "ar")."""
    language: String
    """Opt out of (true) or back into (false) usage analytics, account-wide."""
    analyticsOptOut: Boolean
  }

  input CreateAlertInput {
    """The event ID to create an alert from."""
    eventId: String!
    status: AlertStatus
    """The run that raises the Alert (ADR-0021). \`runKind\` defaults to LIVE;
    a replay job sends REPLAY, and that Alert is not part of the history
    series. Read only for a call with an API key: an Alert that a person
    raises has no run kind. \`pipelineVersion\` and \`runId\` are accepted so
    the pipeline sends one run block on every write; the Alert does not
    store them."""
    runKind: LocationRunKind
    pipelineVersion: String
    runId: String
  }

  input UpdateAlertInput {
    status: AlertStatus
  }

  input CreateManualSignalInput {
    """Data source ID (must be field_officer, partner, or government type)."""
    sourceId: String!
    title: String!
    description: String!
    """Severity score (1–5)."""
    severity: Int
    """URL or reference link."""
    url: String
    """Media URLs (pre-uploaded via /api/upload endpoint)."""
    mediaUrls: [String!]
    """Media files (direct upload via graphql-upload, alternative to mediaUrls)."""
    media: [Upload!]
    locationId: String
    originId: String
    destinationId: String
    """Latitude for automatic geo-resolution."""
    lat: Float
    """Longitude for automatic geo-resolution."""
    lng: Float
    """Arbitrary internal metadata stored in rawData (e.g. notes, recommendAlert).
    Not surfaced in the UI - use freely without schema changes."""
    metadata: JSON
    """Team the signal is being filed under. When present, the caller may be
    any team member on that team instead of a global admin. Purely an
    authorisation hint — the signal itself has no team column; team affiliation
    is derived from location scope.
    Ignored for platform-level callers."""
    teamId: String
  }

  input CreateSignalInput {
    """Signal id minted by the gx pipeline: a lowercase UUIDv5 of the prefixed
    externalId. Requires externalId and a non-manual rawData; any other shape
    is refused with BAD_USER_INPUT. Omit it to get a server-minted id."""
    id: String
    sourceId: String!
    """Stable upstream identifier for idempotent ingestion. If a signal with
    the same (sourceId, externalId) already exists, createSignal returns the
    existing row instead of creating a duplicate. Recommended prefix scheme:
    "gdacs:{eventid}", "acled:{event_id_cnty}"."""
    externalId: String
    """Fingerprint of rawData, for sources whose records get revised in
    place (e.g. IDMC). Optional — most sources never revise a signal after
    creation, so this stays null for them. Seeding it here means an
    immediate follow-up updateSignalContent call (same hash) is a correct
    no-op instead of falsely stamping lastRevisedAt on a brand-new signal."""
    contentHash: String
    """Write-only ingest payload stored internally. Not exposed on Signal queries."""
    rawData: JSON!
    """Pointer to the raw payload blob in the S3 data lake (bronze layer),
    written by the Dagster ingest asset. Optional — rawData carries the payload
    for sources not yet landing in the lake."""
    rawS3Key: String
    publishedAt: String!
    collectedAt: String
    """The clear-pipeline git SHA, kept on the Signal's first location Outcome
    (ADR-0020). Optional."""
    pipelineVersion: String
    """The Dagster run id, kept on the Signal's first location Outcome
    (ADR-0020). Optional."""
    runId: String
    url: String
    title: String
    description: String
    """Severity score (1–5). From data source or estimated by pipeline."""
    severity: Int
    """Reported casualties for the signal."""
    casualties: Int
    """Structured event attributes extracted by the shared event-classification
    LLM. Dates are ISO-8601; accuracy is one of DAY/WEEK/MONTH/YEAR."""
    startDate: String
    startDateAccuracy: DateAccuracy
    endDate: String
    endDateAccuracy: DateAccuracy
    """Natural-hazard magnitude + its unit (e.g. 6.4 "Mw"). Null for non-disaster signals."""
    magnitude: Float
    magnitudeUnit: String
    """Named conflict actors. Omitted/empty for non-conflict signals."""
    actors: [String!]
    """Admin-0 location ids the extracted event touches (countries relation)."""
    countryIds: [String!]
    """Media URLs (source URLs for images, videos, etc.)."""
    media: [String!]
    originId: String
    destinationId: String
    locationId: String
    """Latitude for automatic geo-resolution (resolves to nearest location in hierarchy)."""
    lat: Float
    """Longitude for automatic geo-resolution."""
    lng: Float
    """Optional output of clear-pipeline's text-based geoparser. Additive
    enrichment, stored verbatim for downstream comparison against the
    source's coords. Schema documented on the signals model."""
    geoparsedData: JSON
    """Human-readable name to use when the resolver has to create a new L4
    point location from \`lat\`/\`lng\`. Typically the geoparser's
    top extracted candidate suffixed with " (unresolved)" when the
    Nominatim lookup failed, so audit views show \`al-Obeid (unresolved)\`
    instead of the signal's full paragraph. Ignored when \`locationId\`
    is supplied. When omitted, the resolver falls back to a coord-based
    label like \`Point 15.6280, 30.2156\`."""
    pointName: String
    """The admin-0 location id the source says this point is in. A \`lat\`/\`lng\`
    up to 500 m outside that country is moved just inside it before the L4
    point's parent is resolved, because neighbouring boundary sets disagree at
    the metre scale: a coordinate ACLED, OSM and the source all call Sudanese
    can sit 43 m outside our Sudan polygon and inside Chad, which files the
    Signal under Chad (clear #2236). A point further out than that is left
    alone, since a real cross-border event must stay where it happened.
    Ignored when \`locationId\` is supplied."""
    countryLocationId: String
  }

  input SignalRevisionInput {
    id: String!
    """The revision the caller read; the write applies only if it still matches."""
    revision: Int!
    """The signal's relevance (0–1) from the classification this run made.
    Written with the mark, under the same revision check. Absent or null
    leaves the stored value unchanged. A value outside 0–1 refuses the call.
    Read by markSignalsProcessed only; setEventAggregates refuses it."""
    relevance: Float
  }

  """Absolute event aggregates from the pipeline's recompute. Absent fields are
  left unchanged; explicit nulls clear them."""
  input EventAggregatesInput {
    severity: Int
    casualties: Int
    """BigInt as a decimal string."""
    populationAffected: String
    """BigInt as a decimal string."""
    populationDisplaced: String
    rank: Float!
    title: String
    description: String
    rewriteMembersHash: String
    """Structured event attributes, aggregated from the live members. Absolute:
    an explicit null / empty list clears a fact no live member supports."""
    endedAt: String
    startedAt: String
    startedAtAccuracy: DateAccuracy
    endedAtAccuracy: DateAccuracy
    magnitude: Float
    magnitudeUnit: String
    actors: [String!]
    countryIds: [String!]
  }

  input UpdateSignalContentInput {
    """The signal's id. Alternatively use sourceId + externalId."""
    id: String
    """With externalId: the signal's natural key, unique per source."""
    sourceId: String
    externalId: String
    """Fingerprint of the incoming raw payload. Compared against the
    signal's stored contentHash; content fields are written only when they
    differ."""
    contentHash: String!
    """Superseded upstream. Null or absent leaves the stored flag unchanged."""
    retracted: Boolean
    """Pointer to the raw payload blob in the S3 data lake. Null or absent
    leaves it unchanged; a change alone is metadata-only (no revision bump)."""
    rawS3Key: String
    rawData: JSON!
    url: String
    title: String
    description: String
    severity: Int
    casualties: Int
    """Structured event attributes extracted by the shared event-classification
    LLM. Absent fields leave the stored value unchanged; dates are ISO-8601."""
    startDate: String
    startDateAccuracy: DateAccuracy
    endDate: String
    endDateAccuracy: DateAccuracy
    magnitude: Float
    magnitudeUnit: String
    actors: [String!]
    """Admin-0 location ids the extracted event touches (countries relation).
    When provided, replaces the signal's country set."""
    countryIds: [String!]
    originId: String
    destinationId: String
    locationId: String
    """Fallback geo-resolution, same as CreateSignalInput's lat/lng — used
    when no explicit originId/destinationId/locationId resolved."""
    lat: Float
    lng: Float
    geoparsedData: JSON
    pointName: String
    """The admin-0 location id the source says this point is in. A \`lat\`/\`lng\`
    up to 500 m outside that country is moved just inside it before the L4
    point's parent is resolved, because neighbouring boundary sets disagree at
    the metre scale: a coordinate ACLED, OSM and the source all call Sudanese
    can sit 43 m outside our Sudan polygon and inside Chad, which files the
    Signal under Chad (clear #2236). A point further out than that is left
    alone, since a real cross-border event must stay where it happened.
    Ignored when \`locationId\` is supplied."""
    countryLocationId: String
  }

  input CreateEventInput {
    signalIds: [String!]!
    title: String
    description: String
    descriptionSignals: JSON
    validFrom: String!
    validTo: String
    firstSignalCreatedAt: String!
    lastSignalCreatedAt: String!
    """When the real-world event started (onset), parsed from signal text.
    ISO-8601; null/omitted when no onset could be resolved."""
    startedAt: String
    """ISO-8601 event end (the onset's close), distinct from validTo.
    Null/omitted when no end is known ("ongoing")."""
    endedAt: String
    """Precision of startedAt / endedAt (DAY/WEEK/MONTH/YEAR)."""
    startedAtAccuracy: DateAccuracy
    endedAtAccuracy: DateAccuracy
    """Natural-hazard magnitude + its unit (e.g. 6.4 "Mw"), aggregated from
    member signals. Null for non-disaster events."""
    magnitude: Float
    magnitudeUnit: String
    """Named conflict actors aggregated from member signals."""
    actors: [String!]
    """Admin-0 location ids the event touches (countries relation)."""
    countryIds: [String!]
    originId: String
    destinationId: String
    locationId: String
    types: [String!]!
    """Severity score (1–5). Aggregated from signal severities."""
    severity: Int
    populationAffected: String
    """Estimated population displaced (BigInt as string)."""
    populationDisplaced: String
    """Aggregated casualties for the event (sum across constituent signals)."""
    casualties: Int
    rank: Float!
    """Latitude for automatic geo-resolution (resolves to nearest location in hierarchy)."""
    lat: Float
    """Longitude for automatic geo-resolution."""
    lng: Float
    """Team the event is being filed under. When present, the caller may be
    any team member on that team instead of a global admin. Purely an
    authorisation hint — the event itself has no team column; team affiliation
    is derived from location scope.
    Ignored for platform-level callers."""
    teamId: String
    """The run that makes this write, for the grouping log and the Event
    facts log (ADR-0021). \`runKind\` defaults to LIVE; a replay job sends
    REPLAY. \`pipelineVersion\` is the clear-pipeline git SHA and \`runId\`
    the Dagster run id. clear-api writes to the logs only for a call with
    an API key: a person's Link or edit writes no row."""
    runKind: LocationRunKind
    pipelineVersion: String
    runId: String
  }

  input UpdateEventInput {
    signalIds: [String!]
    title: String
    description: String
    descriptionSignals: JSON
    validFrom: String
    """ISO-8601 event end. Pass \`null\` to clear it ("ongoing / no known end");
    omit it to leave the stored value unchanged."""
    validTo: String
    """ISO-8601. Only ever moves earlier: a value later than the stored one is
    ignored."""
    firstSignalCreatedAt: String
    """ISO-8601. Only ever moves later: a value earlier than the stored one is
    ignored, so an out-of-order signal can't pull it back."""
    lastSignalCreatedAt: String
    """When the real-world event started (onset), parsed from signal text.
    ISO-8601. The pipeline keeps the EARLIEST onset across an event's signals."""
    startedAt: String
    """ISO-8601 event end. Pass \`null\` to clear ("ongoing"); omit to leave
    unchanged. The pipeline keeps the LATEST end across an event's signals."""
    endedAt: String
    """Precision of startedAt / endedAt (DAY/WEEK/MONTH/YEAR)."""
    startedAtAccuracy: DateAccuracy
    endedAtAccuracy: DateAccuracy
    """Natural-hazard magnitude + its unit, aggregated from member signals."""
    magnitude: Float
    magnitudeUnit: String
    """Named conflict actors aggregated from member signals. Replaces the set
    when provided; omit to leave unchanged."""
    actors: [String!]
    """Admin-0 location ids the event touches (countries relation). Replaces
    the set when provided; omit to leave unchanged."""
    countryIds: [String!]
    originId: String
    destinationId: String
    locationId: String
    types: [String!]
    severity: Int
    populationAffected: String
    """Estimated population displaced (BigInt as string)."""
    populationDisplaced: String
    """Aggregated casualties for the event (sum across constituent signals)."""
    casualties: Int
    rank: Float
    """The run that makes this write, for the grouping log and the Event
    facts log (ADR-0021). \`runKind\` defaults to LIVE; a replay job sends
    REPLAY. \`pipelineVersion\` is the clear-pipeline git SHA and \`runId\`
    the Dagster run id. clear-api writes to the logs only for a call with
    an API key: a person's Link or edit writes no row."""
    runKind: LocationRunKind
    pipelineVersion: String
    runId: String
  }

  input CreateDataSourceInput {
    name: String!
    type: String!
    isActive: Boolean
    baseUrl: String
    infoUrl: String
    """Alias set for source-name normalisation (see resolveDataSource)."""
    synonyms: [String!]
    """NATO Admiralty-style reliability grade 1–4; null = ungraded."""
    reliability: Int
  }

  input UpdateDataSourceInput {
    name: String
    type: String
    isActive: Boolean
    baseUrl: String
    infoUrl: String
    """Alias set for source-name normalisation (see resolveDataSource)."""
    synonyms: [String!]
    """NATO Admiralty-style reliability grade 1–4; null = ungraded."""
    reliability: Int
  }

  input CreateLocationInput {
    geoId: Int
    osmId: String
    pCode: String
    name: String!
    level: Int!
    parentId: String
  }

  input UpdateLocationInput {
    geoId: Int
    osmId: String
    pCode: String
    name: String
    level: Int
    parentId: String
  }

  input CreateNotificationInput {
    userId: String!
    message: String!
    notificationType: String!
    actionUrl: String
    actionText: String
  }

  input CreateBulkNotificationsInput {
    """List of user IDs to notify."""
    userIds: [String!]!
    message: String!
    notificationType: String!
    actionUrl: String
    actionText: String
  }

  input AlertNotifyInput {
    """Alert ID to notify subscribers about (uses immediate frequency)."""
    alertId: String!
  }

  input AlertDigestInput {
    """List of alert IDs to include in the digest."""
    alertIds: [String!]!
    """Frequency: daily, weekly, or monthly."""
    frequency: String!
  }

  input AddFeedbackInput {
    """Provide exactly one of eventId, signalId, or crisisId."""
    eventId: String
    signalId: String
    crisisId: String
    """Rating from 1 to 5."""
    rating: Int!
    """Optional textual feedback."""
    text: String
  }

  input AddCommentInput {
    """Provide exactly one of eventId, signalId, crisisId, or analysisAutomationId."""
    eventId: String
    signalId: String
    crisisId: String
    """Discussion on an analysis automation. Shared with everyone who can read it."""
    analysisAutomationId: String
    comment: String!
    """User IDs to tag in the comment."""
    tagUserIds: [String!]
  }

  input ReplyToCommentInput {
    """ID of the comment to reply to."""
    repliedToCommentId: String!
    comment: String!
    """User IDs to tag in the reply."""
    tagUserIds: [String!]
  }

  input UpdateCrisisPopulationInput {
    """Population directly affected by the events (BigInt as string)."""
    populationAffected: String
    """Total population residing within the event admin areas (BigInt as string)."""
    populationInArea: String
    """AI-generated crisis title."""
    title: String
    """AI-generated crisis summary."""
    summary: String
    """LLM-generated forward scenarios. Shape:
       { most_likely, best_case, worst_case, description }."""
    scenarios: JSON
  }

  # ─── Webhook Mutations (platform admin only) ─────────────────────────
  extend type Mutation {
    """Create a new webhook subscription. The response is the only place
    the plaintext secret is returned — persist it in your own records
    (e.g. downstream verifier config) at this moment. To retrieve later,
    use rotateWebhookSubscriptionSecret which generates a fresh one."""
    createWebhookSubscription(input: CreateWebhookSubscriptionInput!): WebhookSubscription!

    """Update a subscription. Only provide fields you want to change."""
    updateWebhookSubscription(id: String!, input: UpdateWebhookSubscriptionInput!): WebhookSubscription!

    """Permanently delete a subscription and all its delivery history."""
    deleteWebhookSubscription(id: String!): Boolean!

    """Generate a new secret and invalidate the old one. Response
    includes the new plaintext secret (same one-shot semantics as
    create)."""
    rotateWebhookSubscriptionSecret(id: String!): WebhookSubscription!

    """Send a synthetic test event to this subscription. Creates a
    WebhookDelivery row and attempts delivery immediately. Payload
    mimics GlitchTip's alert format so downstream verifiers see a
    realistic shape."""
    sendTestWebhookEvent(id: String!): WebhookDelivery!

    """Re-fire a dead-lettered delivery. Resets attemptNumber to 1 and
    schedules an immediate retry via the poller."""
    retryWebhookDelivery(id: String!): WebhookDelivery!
  }

  # ─── Alert Webhook Mutations (team-scoped clear_alert) ───────────────
  extend type Mutation {
    """Create a team-scoped clear_alert webhook subscription. The caller
    must be a team admin, org admin, or platform admin for the team. The
    response is the only place the plaintext secret is returned."""
    createAlertWebhook(input: CreateAlertWebhookInput!): WebhookSubscription!

    """Update a clear_alert webhook. Only provide fields you want to change.
    The secret is never returned here — rotate it with
    rotateAlertWebhookSecret."""
    updateAlertWebhook(id: String!, input: UpdateAlertWebhookInput!): WebhookSubscription!

    """Permanently delete a clear_alert webhook and its delivery history."""
    deleteAlertWebhook(id: String!): Boolean!

    """Generate a new secret for a clear_alert webhook and invalidate the
    old one. Response includes the new plaintext secret (one-shot)."""
    rotateAlertWebhookSecret(id: String!): WebhookSubscription!
  }

  # ─── Tasks (ADR-0010) ────────────────────────────────────────────────
  extend type Mutation {
    """Request an Event enrichment. Always fans out: one Task per enabled
    source kind of the \`kind\` family (server-configured; today
    \`event.impact_prior.web\`, the web search that proposes signals for
    analysts to review), so every Worker proposes on the Event side by side
    and nothing marks it done. Returns the open (PENDING / LEASED) Task per
    kind, in configured order — an already-open one is returned unchanged
    rather than duplicated; only kinds with none get a new Task. Same
    rights as \`escalateEvent\`: a global admin anywhere; a team member
    (incl. a team analyst) for the \`teamId\` they act on behalf of. Capped per
    requester per UTC day, counting requests not Tasks (FORBIDDEN with
    subCode \`DAILY_CAP\`); a request that creates nothing does not count.
    The only family today is \`event.impact_prior\` (a historical name: the
    ImpactPrior itself is computed, see \`Event.computedImpactPriors\`);
    \`horizonYears\` (default 10) is how far back each Worker looks for
    cases."""
    requestEventEnrichment(
      eventId: String!
      kind: String = "event.impact_prior"
      teamId: String
      horizonYears: Int
    ): [Task!]!

    """Decide one web case (V4): a platform admin, or a team analyst or team
    admin on the case's team, accepts or
    rejects it, recorded as who, when and why (the Domain Ontology's
    DecisionRecord). Only from \`proposed\` (CONFLICT otherwise). The
    \`rationale\` is required to reject and optional to accept.

    Accepting writes the case into CLEAR as history, in one transaction:
    a Signal (source \`web_enrichment\`, \`url\` the case's source,
    \`publishedAt\` the date the incident happened, submitted by the decider)
    on the CLEAR Event it describes — the Worker's matched Event, else the
    Event that already carries the same URL, else a new historical Event
    dated to the incident. A Signal with the same URL already in CLEAR is
    reused, not duplicated. Historical Events never alert: their newest
    Signal is the incident's date. The case's figures become Estimates on
    that Event (\`media_report\`, \`event_caused\`). The returned case carries
    \`resultSignalId\` and \`resultEventId\`.

    Rejecting keeps the case, so its URL is never proposed again for that
    Event."""
    decideCaseProposal(id: String!, decision: CaseProposalDecision!, rationale: String): CaseProposal!

    """Cancel a Task. The requester or a platform admin only. A PENDING
    Task is CANCELLED at once; a LEASED one is flagged and becomes
    CANCELLED at the Worker's next heartbeat, completion or failure (its
    result is discarded). Any other status is CONFLICT."""
    cancelTask(id: String!): Task!

    """WORKER CONTRACT (\`worker\` role): lease up to \`limit\` of the
    oldest claimable Tasks of exactly \`kind\` — PENDING, or LEASED past
    their expiry — atomically (\`FOR UPDATE SKIP LOCKED\`), so no two
    Workers hold the same Task. A Worker drains its own source kind
    (\`event.impact_prior.web\`, …). The retired whole-prior kinds — the
    bare \`event.impact_prior\` and \`event.impact_prior.clear\` — are
    BAD_USER_INPUT. \`limit\` is
    clamped to the platform cap. Each lease lasts TASK_LEASE_MINUTES;
    heartbeat to keep it."""
    claimTasks(kind: String!, limit: Int = 1): [Task!]!
    # Each leased row carries a fresh \`leaseToken\`; keep it for the writes below.

    """WORKER CONTRACT: keep a lease alive. Extends \`leaseExpiresAt\` by
    TASK_LEASE_MINUTES from now. Only the lease owner, only while LEASED
    (CONFLICT \`NOT_LEASED\`, FORBIDDEN \`NOT_LEASE_OWNER\` — the latter
    means the lease lapsed and was reclaimed, so this \`leaseToken\` is
    stale; stop working on it). If cancellation was requested, the Task becomes
    CANCELLED and the Worker should stop."""
    heartbeatTask(id: String!, leaseToken: String!): Task!

    """WORKER CONTRACT: give the Task up with an error. It returns to
    PENDING for another Worker (or attempt) while attempts remain, and
    becomes FAILED with this as its \`lastError\` once \`maxAttempts\`
    claims have been used. Only the lease owner, only while LEASED."""
    failTask(id: String!, leaseToken: String!, error: String!): Task!

    """WORKER CONTRACT: report the Task done. \`result\` is the raw output
    (audit only). For an \`event.impact_prior.web\` Task, pass \`cases\`
    and \`methodVersion\` (V4): one CaseProposal per case, each decided on
    its own (outcome \`produced\`); a URL already proposed for the Event is
    skipped (\`no_new_cases\` when all were); an empty list or none records
    \`no_prior_found\`. For a \`place_name.locate.web\` Task, pass
    \`place\` and \`methodVersion\`: one place proposal is stored beside
    the queue row and the Task's outcome is the proposal's (\`found\`,
    \`not_found\`, \`not_a_place\`). A point outside the country of the
    place name is refused (BAD_USER_INPUT \`POINT_OUTSIDE_COUNTRY\`):
    nothing is stored and the Task stays LEASED, so correct the point or fail
    the Task. Any other kind completes with \`result\` only. The
    whole-prior \`impactPrior\` input was removed (2026-10-08): the
    ImpactPrior is computed from history. Only the lease owner,
    only while LEASED (CONFLICT
    \`NOT_LEASED\`, FORBIDDEN \`NOT_LEASE_OWNER\`). If cancellation was
    requested meanwhile the Task becomes CANCELLED and the result is
    discarded."""
    completeTask(
      id: String!
      leaseToken: String!
      result: JSON!
      usage: TaskUsageInput
      cases: [CaseProposalInput!]
      """The place proposal of a \`place_name.locate.web\` Task; required
      for that kind and refused for every other."""
      place: PlaceProposalInput
      """Skill or handler version that produced \`cases\` or \`place\`;
      required with either."""
      methodVersion: String
    ): Task!
  }

  # ─── Briefs (platform admin only) ────────────────────────────────────
  extend type Mutation {
    """Start a draft Brief for one area. The window ends now and starts
    24 hours, 7 days or 30 days earlier, by cadence."""
    createBrief(input: CreateBriefInput!): Brief!

    """Edit a draft Brief's text. Only the fields given change. Every
    mutation on a sent Brief or its items is BAD_USER_INPUT "Brief already
    sent"."""
    updateBrief(id: String!, input: UpdateBriefInput!): Brief!

    """Move a draft Brief's window end to now and its start back by the
    cadence."""
    refreshBriefWindow(id: String!): Brief!

    """Delete a draft Brief and its items. Sent Briefs are kept."""
    deleteBrief(id: String!): Boolean!

    """Pick an Alert, Event or Signal into a draft Brief, at the end of its
    kind's group. The snapshot is built from the live row; the client never
    supplies it. Picking the same item again returns the existing one.
    NOT_FOUND when the entity doesn't exist."""
    addBriefItem(briefId: String!, kind: BriefItemKind!, entityId: String!): BriefItem!

    """Unpick an item from a draft Brief."""
    removeBriefItem(itemId: String!): Boolean!

    """Set or clear (null or blank) an item's analyst note."""
    updateBriefItemNote(itemId: String!, note: String): BriefItem!

    """Reorder one kind's group. \`itemIds\` must list every item of that
    kind in the Brief exactly once, in the new order."""
    reorderBriefItems(briefId: String!, kind: BriefItemKind!, itemIds: [String!]!): [BriefItem!]!

    """Email the Brief to one address, with [TEST] in the subject and no
    unsubscribe link. \`to\` defaults to the caller's own address (also
    when blank). Changes nothing. False when the email provider refused
    it."""
    sendBriefTest(id: String!, to: String): Boolean!

    """Send a draft Brief to a Recipient list and freeze it. In one
    transaction it rewrites every item's snapshot from live data (keeping
    the stored one when the entity is gone), stores the counts and marks
    the Brief sent; then it emails every member who hasn't unsubscribed,
    each with their own unsubscribe link. Failed emails are counted, not
    retried. BAD_USER_INPUT when the Brief is already sent, the list has
    no one to send to, or the window was refreshed during the send (send
    again)."""
    sendBrief(id: String!, recipientListId: String!): BriefSendResult!

    """Create an empty Recipient list. BAD_USER_INPUT when the name is
    blank or taken."""
    createRecipientList(name: String!): RecipientList!

    """Add an address to a Recipient list, lower-cased. It need not belong
    to a CLEAR user. An address already on the list is returned unchanged,
    so re-adding never clears an unsubscribe."""
    addRecipientListMember(listId: String!, email: String!): RecipientListMember!

    """Take an address off its Recipient list."""
    removeRecipientListMember(memberId: String!): Boolean!
  }
`;
