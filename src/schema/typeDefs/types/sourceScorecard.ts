import { gql } from "graphql-tag";

export const sourceScorecardTypeDef = gql`
  """
  The range of UTC days to score data sources over. Every field is optional.
  """
  input SourceScorecardInput {
    """Start of the range, inclusive. Defaults to 00:00 UTC of the day 29 days before \`to\`'s day, so the default range is 30 days."""
    from: DateTime
    """End of the range, inclusive. Defaults to now. The range spans at most 92 UTC days."""
    to: DateTime
    """The relevance a Signal must reach to count as relevant, 0 to 1 (the pipeline sends its own grouping threshold). Without it, \`relevantSignals\` is null."""
    relevanceThreshold: Float
  }

  """
  How a source stands on the last measured day of the range.
  """
  enum SourceScorecardStatus {
    """No ingested Signal from this source, ever (up to the measuring instant)."""
    NEVER_SEEN
    """The source delivers but has no expected cadence, so it cannot be late. Add it to the expected list to judge it."""
    NO_CADENCE_SET
    """The source has a cadence, but no day of the range has ended yet, so its schedule cannot be judged."""
    NOT_MEASURED
    """Within its cadence on the last measured day, as \`SOURCES_ON_SCHEDULE\` judges it."""
    ON_SCHEDULE
    """Outside its cadence on the last measured day."""
    LATE
  }

  """
  Source scorecard v1: whether each data feed arrives, and on time, read from
  the ingested Signals already stored (ingested means brought in by a
  pipeline, not filed by hand, not retracted, not dummy). Volume and days
  with no Signal count Signals by \`collectedAt\` (when CLEAR received them),
  per UTC day; a day is measured once it has ended. Freshness runs from the
  latest \`publishedAt\` to \`measuredAt\`. Ingest lag is \`collectedAt\` minus
  \`publishedAt\` of the Signals received in the range. Schedule reuses source
  health (ADR-0017): same cadences, same judgement, so \`onScheduleDays\`
  equals \`SOURCES_ON_SCHEDULE\` for the same range and source. Counts only.
  """
  type SourceScorecard {
    """Start of the range scored."""
    from: DateTime!
    """End of the range scored."""
    to: DateTime!
    """The instant freshness is measured at: \`to\`, or now if sooner."""
    measuredAt: DateTime!
    """
    One row per source: every expected feed, even one with no row, and every
    active row of an automated type (api, email, news, webhook). Human-entry
    sources are left out: their Signals are not ingested ones. Expected feeds
    first, in expected-list order, then the others by name.
    """
    sources: [SourceScorecardSource!]!
    """Each source of \`sources\` per measured day, zero-filled, in \`sources\` order then ascending."""
    series: [SourceScorecardDay!]!
  }

  """One data source's scorecard over the range."""
  type SourceScorecardSource {
    """\`DataSource.name\`, e.g. \`acled\`."""
    source: String!
    """False for an expected feed that has no data source row: its Signals cannot be stored."""
    registered: Boolean!
    """\`DataSource.type\`; null when not registered."""
    type: String
    """\`DataSource.isActive\`; null when not registered."""
    isActive: Boolean
    """How the source stands on the last measured day."""
    status: SourceScorecardStatus!
    """The most days that may pass between two deliveries; null = no cadence set."""
    cadenceDays: Int
    """Ingested Signals received on the measured days."""
    signals: Int!
    """Days of the range that have ended."""
    daysMeasured: Int!
    """Measured days with no ingested Signal."""
    daysWithoutSignal: Int!
    """Measured days on which the source was within its cadence; null when no cadence is set."""
    onScheduleDays: Int
    """The latest \`publishedAt\` of an ingested Signal up to \`measuredAt\`; null when never seen."""
    lastPublishedAt: DateTime
    """Seconds from \`lastPublishedAt\` to \`measuredAt\`; null when never seen."""
    freshnessSeconds: Float
    """The latest \`collectedAt\` (the instant CLEAR received it) of an ingested Signal received in the range, up to \`measuredAt\`; null when none in the range."""
    lastCollectedAt: DateTime
    """Seconds from \`lastCollectedAt\` to \`measuredAt\`: how long the source has sent nothing. Null when nothing was received in the range."""
    silenceSeconds: Float
    """Median of \`collectedAt\` minus \`publishedAt\`, in seconds, over the Signals received in the range; null when none."""
    ingestLagMedianSeconds: Float
    """90th percentile of the same lag, in seconds; null when none."""
    ingestLagP90Seconds: Float
    """Signals received in the range whose \`publishedAt\` is after their \`collectedAt\` (a clock or date-parsing issue)."""
    negativeLagSignals: Int!
    """Ingested Signals received in the range that are PROCESSED and carry a relevance. Signals processed before relevance was stored have none and are not counted."""
    scoredSignals: Int!
    """Of \`scoredSignals\`, those whose relevance is at least \`relevanceThreshold\`; null when no threshold was given. The share of relevant Signals is this over \`scoredSignals\`, unknown when that is 0."""
    relevantSignals: Int
  }

  """One source on one measured UTC day."""
  type SourceScorecardDay {
    source: String!
    """00:00 UTC of the day."""
    day: DateTime!
    """Ingested Signals received that day."""
    signals: Int!
    """Within its cadence that day; null when no cadence is set."""
    onSchedule: Boolean
  }
`;
