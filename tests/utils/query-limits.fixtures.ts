/**
 * Real client queries the GraphQL limits must let through (tests/utils/
 * query-limits.test.ts). Measured 2 Dec 2026 from clear-mvp origin/dev
 * 8447b639, clear-mcp origin/main 4c3ef6d and clear-pipeline origin/dev
 * 2d984b1: per client, the three deepest and the three largest operations,
 * and clear-mvp's loop-built alias queries at the sizes they reach.
 *
 * Refresh when a client adds a deeper or larger query.
 */

export interface ClientQueryFixture {
  name: string;
  query: string;
}

/**
 * clear-mvp builds some queries as one aliased root field per id, e.g.
 * `query CitedEvents($e0: String!, $e1: String!) { e0: event(id: $e0) { … } e1: … }`.
 */
function fanOut(
  op: string,
  varType: string,
  prefix: string,
  field: string,
  arg: string,
  selection: string,
  n: number,
): string {
  const vars = Array.from({ length: n }, (_, i) => `$${prefix}${i}: ${varType}`).join(", ");
  const body = Array.from({ length: n }, (_, i) => `${prefix}${i}: ${field}(${arg}: $${prefix}${i}) ${selection}`).join("\n");
  return `query ${op}(${vars}) {\n${body}\n}`;
}

export const CLIENT_QUERY_FIXTURES: ClientQueryFixture[] = [
  {
    name: "clear-mvp src/server/api/routers/crises.ts:144 Crises (depth 7, 76 fields)",
    query: "query Crises {\n    crises {\n      \n  id\n  title\n  createdAt\n  summary\n  severity\n  generalLocation { \n  id name level ancestorIds\n  parent { id parent { id parent { id } } }\n  ancestors { id name level }\n }\n  needs\n  populationAffected\n  populationInArea\n  events {\n    id title severity rank firstSignalCreatedAt lastSignalCreatedAt\n    generalLocation { \n  id name level ancestorIds\n  parent { id parent { id parent { id } } }\n  ancestors { id name level }\n }\n    originLocation { \n  id name level ancestorIds\n  parent { id parent { id parent { id } } }\n  ancestors { id name level }\n }\n    destinationLocation { \n  id name level ancestorIds\n  parent { id parent { id parent { id } } }\n  ancestors { id name level }\n }\n  }\n\n    }\n  }",
  },
  {
    name: "clear-mvp src/server/api/routers/alerts.ts:174 Alerts (depth 6, 119 fields)",
    query: "query Alerts($status: AlertStatus, $teamId: String, $includeDummy: Boolean) {\n    alerts(status: $status, teamId: $teamId, includeDummy: $includeDummy) {\n      id\n      status\n      event { \n  id\n  title\n  description\n  types\n  severity\n  isDummy\n  rank\n  firstSignalCreatedAt\n  lastSignalCreatedAt\n  populationAffected\n  generalLocation { \n  id name level geoId ancestorIds geometry pointType\n  parent { id name }\n  ancestors { id name level }\n }\n  originLocation { \n  id name level geoId ancestorIds geometry pointType\n  parent { id name }\n  ancestors { id name level }\n }\n  destinationLocation { \n  id name level geoId ancestorIds geometry pointType\n  parent { id name }\n  ancestors { id name level }\n }\n  signals { \n  id\n  source { id name type }\n  title\n  description\n  severity\n  url\n  publishedAt\n  collectedAt\n  generalLocation { \n  id name level geoId ancestorIds geometry pointType\n  parent { id name }\n  ancestors { id name level }\n }\n  originLocation { \n  id name level geoId ancestorIds geometry pointType\n  parent { id name }\n  ancestors { id name level }\n }\n  destinationLocation { \n  id name level geoId ancestorIds geometry pointType\n  parent { id name }\n  ancestors { id name level }\n }\n }\n  alerts { id status }\n }\n    }\n  }",
  },
  {
    name: "clear-mvp src/server/api/routers/alerts.ts:184 Alert (depth 6, 119 fields)",
    query: "query Alert($id: String!) {\n    alert(id: $id) {\n      id\n      status\n      event { \n  id\n  title\n  description\n  types\n  severity\n  isDummy\n  rank\n  firstSignalCreatedAt\n  lastSignalCreatedAt\n  populationAffected\n  generalLocation { \n  id name level geoId ancestorIds geometry pointType\n  parent { id name }\n  ancestors { id name level }\n }\n  originLocation { \n  id name level geoId ancestorIds geometry pointType\n  parent { id name }\n  ancestors { id name level }\n }\n  destinationLocation { \n  id name level geoId ancestorIds geometry pointType\n  parent { id name }\n  ancestors { id name level }\n }\n  signals { \n  id\n  source { id name type }\n  title\n  description\n  severity\n  url\n  publishedAt\n  collectedAt\n  generalLocation { \n  id name level geoId ancestorIds geometry pointType\n  parent { id name }\n  ancestors { id name level }\n }\n  originLocation { \n  id name level geoId ancestorIds geometry pointType\n  parent { id name }\n  ancestors { id name level }\n }\n  destinationLocation { \n  id name level geoId ancestorIds geometry pointType\n  parent { id name }\n  ancestors { id name level }\n }\n }\n  alerts { id status }\n }\n    }\n  }",
  },
  {
    name: "clear-mvp src/server/api/routers/crises.ts:163 Crisis (depth 5, 118 fields)",
    query: "query Crisis($id: String!) {\n    crisis(id: $id) {\n      \n  id\n  title\n  summary\n  severity\n  generalLocation { \n  id name level geoId ancestorIds geometry population\n  parent { id name }\n  metadata { type data }\n  ancestors { id name level population metadata { type data } }\n }\n  needs\n  scenarios\n  populationAffected\n  populationInArea\n  attachments\n  events { \n  id\n  title\n  description\n  types\n  severity\n  isDummy\n  rank\n  firstSignalCreatedAt\n  lastSignalCreatedAt\n  populationAffected\n  populationDisplaced\n  generalLocation { \n  id name level geoId ancestorIds geometry population\n  parent { id name }\n  metadata { type data }\n }\n  originLocation { \n  id name level geoId ancestorIds geometry population\n  parent { id name }\n  metadata { type data }\n }\n  destinationLocation { \n  id name level geoId ancestorIds geometry population\n  parent { id name }\n  metadata { type data }\n }\n  signals { \n  id\n  source { id name type baseUrl infoUrl }\n  title\n  description\n  severity\n  url\n  publishedAt\n  collectedAt\n  generalLocation { \n  id name level geometry\n }\n  originLocation { \n  id name level geometry\n }\n  destinationLocation { \n  id name level geometry\n }\n }\n  alerts { id status }\n }\n\n    }\n  }",
  },
  {
    name: "clear-mcp src/gql/gql.ts:32 ClearListAlerts (depth 5, 26 fields)",
    query: "query ClearListAlerts($input: AlertsPageInput) {\n    alertsPage(input: $input) {\n      totalCount\n      hasMore\n      items {\n        id\n        status\n        createdAt\n        event {\n          id\n          severity\n          types\n          title\n          description\n          firstSignalCreatedAt\n          originLocation {\n            id\n            name\n            level\n          }\n          destinationLocation {\n            id\n            name\n            level\n          }\n          generalLocation {\n            id\n            name\n            level\n          }\n        }\n      }\n    }\n  }",
  },
  {
    name: "clear-mcp src/gql/gql.ts:29 ClearGetEvent (depth 4, 34 fields)",
    query: "query ClearGetEvent($id: String!) {\n    event(id: $id) {\n      id\n      severity\n      types\n      title\n      description\n      firstSignalCreatedAt\n      lastSignalCreatedAt\n      startedAt\n      casualties\n      populationAffected\n      populationDisplaced\n      rank\n      isDummy\n      originLocation {\n        id\n        name\n        level\n      }\n      destinationLocation {\n        id\n        name\n        level\n      }\n      generalLocation {\n        id\n        name\n        level\n      }\n      alerts {\n        id\n        status\n      }\n      signals {\n        id\n        publishedAt\n        source {\n          name\n        }\n      }\n    }\n  }",
  },
  {
    name: "clear-mcp src/gql/gql.ts:27 ClearGetAlert (depth 4, 26 fields)",
    query: "query ClearGetAlert($id: String!) {\n    alert(id: $id) {\n      id\n      status\n      createdAt\n      updatedAt\n      event {\n        id\n        severity\n        types\n        title\n        description\n        firstSignalCreatedAt\n        lastSignalCreatedAt\n        startedAt\n        originLocation {\n          id\n          name\n          level\n        }\n        destinationLocation {\n          id\n          name\n          level\n        }\n        generalLocation {\n          id\n          name\n          level\n        }\n      }\n    }\n  }",
  },
  {
    name: "clear-mcp src/gql/gql.ts:30 ClearGetSignal (depth 3, 31 fields)",
    query: "query ClearGetSignal($id: String!) {\n    signal(id: $id) {\n      id\n      status\n      publishedAt\n      collectedAt\n      processedAt\n      severity\n      casualties\n      url\n      externalId\n      isDummy\n      title\n      description\n      source {\n        name\n        type\n        reliability\n      }\n      originLocation {\n        id\n        name\n        level\n      }\n      destinationLocation {\n        id\n        name\n        level\n      }\n      generalLocation {\n        id\n        name\n        level\n      }\n      events {\n        id\n      }\n    }\n  }",
  },
  {
    name: "clear-pipeline src/clear_pipeline/providers/clear_api.py:1688 EventForCrisis (depth 4, 30 fields)",
    query: "query EventForCrisis($id: String!) {\n  event(id: $id) {\n    id\n    title\n    description\n    types\n    severity\n    populationAffected\n    validFrom\n    validTo\n    originLocation { id ancestorIds name metadata { type data } }\n    destinationLocation { id ancestorIds name metadata { type data } }\n    generalLocation { id ancestorIds name metadata { type data } }\n  }\n}",
  },
  {
    name: "clear-pipeline src/clear_pipeline/providers/clear_api.py:233 AggregatedDatapoint (depth 4, 29 fields)",
    query: "query AggregatedDatapoint(\n  $locationId: String,\n  $windowStart: DateTime!,\n  $windowEnd: DateTime!,\n  $windowKind: String!,\n  $schemaVersion: String,\n) {\n  aggregatedDatapoint(\n    locationId: $locationId,\n    windowStart: $windowStart,\n    windowEnd: $windowEnd,\n    windowKind: $windowKind,\n    schemaVersion: $schemaVersion,\n  ) {\n    id\n    windowStart\n    windowEnd\n    windowKind\n    locationId\n    data\n    contributingReportIds\n    newestSourceAt\n    oldestSourceAt\n    dataQualityScore\n    reportCount\n    validFrom\n    validTo\n    schemaVersion\n    onDemand\n    estimatedCurrentTotals {\n      displacement { total stock flowsSince t0 flowCount }\n      returns { total stock flowsSince t0 flowCount }\n    }\n  }\n}",
  },
  {
    name: "clear-pipeline src/clear_pipeline/providers/clear_api.py:1728 EventWithSignals (depth 4, 19 fields)",
    query: "query EventWithSignals($id: String!) {\n  event(id: $id) {\n    id\n    title\n    description\n    types\n    severity\n    casualties\n    populationAffected\n    signals {\n      id\n      title\n      description\n      severity\n      casualties\n      publishedAt\n      source { id name type }\n    }\n  }\n}",
  },
  {
    name: "clear-pipeline src/clear_pipeline/providers/clear_api.py:1924 PendingSignals (depth 3, 41 fields)",
    query: "query PendingSignals($first: Int, $source: String) {\n  pendingSignals(first: $first, source: $source) {\n    id\n    externalId\n    title\n    description\n    severity\n    casualties\n    publishedAt\n    url\n    status\n    revision\n    retracted\n    rawS3Key\n    source { id name }\n    originLocation { id name level ancestorIds }\n    destinationLocation { id name level ancestorIds }\n    generalLocation { id name level ancestorIds geometry pointType }\n    locationCorrectedAt\n    events { id title types severity casualties populationAffected }\n  }\n}",
  },
  {
    name: "clear-pipeline src/clear_pipeline/providers/clear_api.py:1930 PendingRecomputes (depth 3, 41 fields)",
    query: "query PendingRecomputes($first: Int) {\n  pendingRecomputes(first: $first) {\n    id\n    externalId\n    title\n    description\n    severity\n    casualties\n    publishedAt\n    url\n    status\n    revision\n    retracted\n    rawS3Key\n    source { id name }\n    originLocation { id name level ancestorIds }\n    destinationLocation { id name level ancestorIds }\n    generalLocation { id name level ancestorIds geometry pointType }\n    locationCorrectedAt\n    events { id title types severity casualties populationAffected }\n  }\n}",
  },
  {
    name: "clear-pipeline src/clear_pipeline/providers/clear_api.py:1957 EventMembers (depth 3, 39 fields)",
    query: "query EventMembers($eventId: String!, $first: Int) {\n  eventMembers(eventId: $eventId, first: $first) {\n    id\n    revision\n    externalId\n    title\n    description\n    severity\n    casualties\n    startDate\n    startDateAccuracy\n    endDate\n    endDateAccuracy\n    magnitude\n    magnitudeUnit\n    actors\n    countries { id }\n    publishedAt\n    url\n    rawS3Key\n    source { id name type }\n    originLocation { id name level ancestorIds }\n    destinationLocation { id name level ancestorIds }\n    generalLocation { id name level ancestorIds }\n  }\n}",
  },
  {
    name: "clear-mvp routers/tasks.ts MyTaskEvents, 500 aliases (Inbox: recent + pending + leased)",
    query: fanOut("MyTaskEvents", "String!", "e", "event", "id", "{ id title }", 500),
  },
  {
    name: "clear-mvp routers/analysis.ts CitedEvents, 100 aliases (EVENTS_LIMIT)",
    query: fanOut("CitedEvents", "String!", "e", "event", "id", "{ id title types severity firstSignalCreatedAt lastSignalCreatedAt casualties populationDisplaced representativePoint { id name level geometry } generalLocation { id name level ancestors { id name level } } }", 100),
  },
  {
    name: "clear-mvp routers/analysis.ts CitedEvents, 200 aliases (hydrateAnalysis, uncapped)",
    query: fanOut("CitedEvents", "String!", "e", "event", "id", "{ id title types severity firstSignalCreatedAt lastSignalCreatedAt casualties populationDisplaced representativePoint { id name level geometry } generalLocation { id name level ancestors { id name level } } }", 200),
  },
  {
    name: "clear-mvp routers/situationAnalysis.ts ReportMeta, 100 aliases",
    query: fanOut("ReportMeta", "String!", "r", "reportDatapoint", "reportId", "{ reportId reportTitle sourceUrl publishedAt source { name } }", 100),
  },
  {
    name: "clear-mvp routers/analysis.ts ScopeNeedsLocations, 30 aliases (chunk size)",
    query: fanOut("ScopeNeedsLocations", "String!", "l", "location", "id", "{ id level population ancestorIds metadata { type data } ancestors { id level population metadata { type data } } }", 30),
  },
];
