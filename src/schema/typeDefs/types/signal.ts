import { gql } from "graphql-tag";

export const signalTypeDef = gql`
  """Which kind of pipeline run wrote a log row: a location Outcome (ADR-0020)
  or a grouping log Link (ADR-0021)."""
  enum LocationRunKind {
    """The run that processes a Signal for the first time, after ingest."""
    LIVE
    """A run that re-processes a Signal that a Live run already processed."""
    REPLAY
  }

  """Durable processing status for the Dagster event-driven drain (pending
  work only; see \`retracted\`). NEW = awaiting first grouping; PROCESSED =
  classify→group→alert done; FAILED = terminal failure; NEEDS_RECOMPUTE =
  grouped, then changed (content revision or retraction flip), so its events
  must be re-aggregated from their live members."""
  enum SignalStatus {
    NEW
    PROCESSED
    FAILED
    NEEDS_RECOMPUTE
  }

  """What an other site of a Signal is (ADR-0025)."""
  enum SignalSiteKind {
    """A place the Signal's text names, that the pipeline resolved."""
    NAMED_SITE
  }

  """An other site of a Signal: a place its text names, beside the primary
  location (\`generalLocation\`). Grouping reads the primary location only."""
  type SignalSite {
    """The CLEAR location of the site (a level-4 point or an admin area)."""
    location: Location!
    """The name as the Signal's text gives it."""
    name: String
    kind: SignalSiteKind!
  }

  """One other site to store on a Signal (\`setSignalOtherSites\`)."""
  input SignalSiteInput {
    locationId: String!
    """The name as the Signal's text gives it."""
    name: String
    """Defaults to NAMED_SITE."""
    kind: SignalSiteKind
  }

  """A source observation ingested from a data source or filed manually.
  Upstream source payloads are stored internally and are not returned on this type."""
  type Signal {
    id: String!
    """The data source this signal was collected from."""
    source: DataSource!
    """Processing status for the pipeline drain (NEW until downstream runs)."""
    status: SignalStatus!
    """When the downstream pipeline finished processing this signal (null while NEW)."""
    processedAt: DateTime
    """Fingerprint of the source's raw data, for sources whose records get
    revised in place (e.g. IDMC). Null for sources that never revise a signal
    after creation."""
    contentHash: String
    """When the signal last had a content revision or retraction flip via
    updateSignalContent. Not set by the first contentHash seed. Null if never
    revised."""
    lastRevisedAt: DateTime
    """Superseded upstream. Reversible. A retracted signal keeps its event
    links but is excluded from event aggregates and the NEW drain queue."""
    retracted: Boolean!
    """Count of effective changes via updateSignalContent. Compare-and-set
    token for markSignalsProcessed(items:)."""
    revision: Int!
    """Pointer to the raw payload blob in the S3 data lake, when landed there."""
    rawS3Key: String
    """Stable upstream identifier (e.g. "acled:{event_id_cnty}"). Used to
    deduplicate ingestion — (source, externalId) is unique."""
    externalId: String
    """How exactly the source placed its own coordinates, read from the stored
    source payload. ACLED only (its \`geo_precision\`): 1 = the exact place,
    2 = the centroid of a town or area near it, 3 = the centroid of a district
    or wider region. Null for other sources, or when the payload has no valid
    value."""
    sourcePrecision: Int
    """The source's own latitude for the signal, in decimal degrees, read from
    the stored source payload. ACLED only. This is where the source put the
    event, which can differ from the signal's stored location (a place of the
    same name). Read it with \`sourcePrecision\`. Null for other sources."""
    sourceLatitude: Float
    """The source's own longitude, as \`sourceLatitude\`."""
    sourceLongitude: Float
    publishedAt: DateTime!
    collectedAt: DateTime!
    url: String
    title: String
    description: String
    """Severity score (1–5). From data source or estimated by pipeline."""
    severity: Int
    """Relevance (0–1): how likely this signal reports a real humanitarian
    event, as the pipeline's classifier scored it when it processed the
    signal. Signals below the pipeline's threshold are not grouped into
    events. Null means not classified (signals processed before it was
    recorded, or never processed), never 0."""
    relevance: Float
    """Reported casualties for the signal. Sourced from ACLED's fatalities
    field; for some other feeds, parsed from the raw text via regex."""
    casualties: Int
    """Real-world event onset extracted from this signal by the shared
    event-classification LLM. Null when no onset was resolved."""
    startDate: DateTime
    """Precision of \`startDate\` (DAY = exact day; coarser = week/month/year)."""
    startDateAccuracy: DateAccuracy
    """Real-world event close extracted from this signal. Null = ongoing/unknown."""
    endDate: DateTime
    """Precision of \`endDate\`."""
    endDateAccuracy: DateAccuracy
    """Natural-hazard magnitude (e.g. 6.4). Null for non-disaster signals."""
    magnitude: Float
    """Unit for \`magnitude\` (e.g. "Mw", "km/h"). Null when no magnitude."""
    magnitudeUnit: String
    """Named conflict actors extracted from this signal. Empty for
    non-conflict signals."""
    actors: [String!]!
    """Countries the extracted event touches, resolved to admin-0 locations."""
    countries: [Location!]!
    """Glide code the pipeline grouped this signal with. Null for signals
    grouped before it was recorded, or never grouped."""
    glideCode: String
    """Media URLs (S3 keys for manual uploads, or source URLs for pipeline signals)."""
    media: [String!]!
    """Whether this is seed/demo data."""
    isDummy: Boolean!
    """Origin location of the signal."""
    originLocation: Location
    """Destination location of the signal."""
    destinationLocation: Location
    """General location (when no origin/destination)."""
    generalLocation: Location
    """The other places the signal's text names, beside its primary location
    (ADR-0025). Empty when the text names one place or none. Never one of the
    signal's own general, origin or destination locations. Grouping does not
    read these."""
    otherSites: [SignalSite!]!
    """Events this signal is linked to."""
    events: [Event!]!
    """User feedback on this signal."""
    feedbacks: [UserFeedback!]!
    """User comments on this signal."""
    comments: [UserComment!]!
    """Open Location challenge for this signal, if any (null when none)."""
    locationChallenge: SignalLocationChallenge
    """When a decided Location challenge last wrote this signal's location (a
    person corrected it); null when the location is the source's. Source
    revisions keep a corrected location."""
    locationCorrectedAt: DateTime
    """When a person last set this signal's severity (updateSignalSeverity
    from a signed-in user); null while the severity is the source's or the
    pipeline's. A pipeline write keeps a decided severity: a refused write
    returns the signal with the kept severity and this field set."""
    severityCorrectedAt: DateTime
  }
`;
