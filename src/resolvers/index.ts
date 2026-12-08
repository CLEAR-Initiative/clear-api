import type { IResolvers } from "@graphql-tools/utils";
import { scalarResolvers } from "./scalars.resolver.js";
import { authResolvers } from "./auth.resolver.js";
import { userResolvers } from "./user.resolver.js";
import { alertResolvers } from "./alert.resolver.js";
import { signalResolvers } from "./signal.resolver.js";
import { signalLocationChallengeResolvers } from "./signalLocationChallenge.resolver.js";
import { eventResolvers } from "./event.resolver.js";
import { estimateResolvers } from "./estimate.resolver.js";
import { dataSourceResolvers } from "./dataSource.resolver.js";
import { locationResolvers } from "./location.resolver.js";
import { notificationResolvers } from "./notification.resolver.js";
import { featureFlagResolvers } from "./featureFlag.resolver.js";
import { apiKeyResolvers } from "./apiKey.resolver.js";
import { apiSignalSourceGrantResolvers } from "./apiSignalSourceGrant.resolver.js";
import { devUserResolvers } from "./devUser.resolver.js";
import { publicEventResolvers } from "./publicEvent.resolver.js";
import { disasterTypeResolvers } from "./disasterType.resolver.js";
import { organisationResolvers } from "./organisation.resolver.js";
import { teamResolvers } from "./team.resolver.js";
import { feedbackResolvers } from "./feedback.resolver.js";
import { invitationResolvers } from "./invitation.resolver.js";
import { subscriptionResolvers } from "./subscription.resolver.js";
import { crisisResolvers } from "./crisis.resolver.js";
import { locationMetadataResolvers } from "./locationMetadata.resolver.js";
import { nominatimCacheResolvers } from "./nominatimCache.resolver.js";
import { paginationResolvers } from "./pagination.resolver.js";
import { activityLogResolvers } from "./activityLog.resolver.js";
import { pipelineCountryResolvers } from "./pipelineCountry.resolver.js";
import { translationResolvers } from "./translation.resolver.js";
import { knowledgebaseResolvers } from "./knowledgebase.resolver.js";
import { gazetteerResolvers } from "./gazetteer.resolver.js";
import { unresolvedPlaceNameResolvers } from "./unresolvedPlaceName.resolver.js";
import { placeAliasResolvers } from "./placeAlias.resolver.js";
import { datapointResolvers } from "./datapoint.resolver.js";
import { situationAnalysisResolvers } from "./situationAnalysis.resolver.js";
import { analysisResolvers } from "./analysis.resolver.js";
import { analysisDatapointResolvers } from "./analysisDatapoint.resolver.js";
import { reportFigureResolvers } from "./reportFigure.resolver.js";
import { webhookResolvers } from "./webhook.resolver.js";
import { groundResolvers } from "./ground.resolver.js";
import { conversationResolvers } from "./conversation.resolver.js";
import { taskResolvers } from "./task.resolver.js";
import { metricsResolvers } from "./metrics.resolver.js";
import { briefResolvers } from "./brief.resolver.js";
import { decisionResolvers } from "./decision.resolver.js";
import { guardMutationsForReadOnlyKeys } from "./read-only-key-guard.js";

/**
 * The resolvers as written, before the read-only key guard wraps each
 * Mutation field. For tests that read a resolver's source; the server uses
 * `resolvers` below.
 */
export const resolverModules: IResolvers[] = [
  scalarResolvers,
  authResolvers,
  userResolvers,
  alertResolvers,
  signalResolvers,
  signalLocationChallengeResolvers,
  eventResolvers,
  estimateResolvers,
  dataSourceResolvers,
  locationResolvers,
  notificationResolvers,
  featureFlagResolvers,
  apiKeyResolvers,
  apiSignalSourceGrantResolvers,
  devUserResolvers,
  publicEventResolvers,
  disasterTypeResolvers,
  organisationResolvers,
  teamResolvers,
  feedbackResolvers,
  invitationResolvers,
  subscriptionResolvers,
  crisisResolvers,
  locationMetadataResolvers,
  nominatimCacheResolvers,
  paginationResolvers,
  activityLogResolvers,
  pipelineCountryResolvers,
  translationResolvers,
  knowledgebaseResolvers,
  gazetteerResolvers,
  unresolvedPlaceNameResolvers,
  placeAliasResolvers,
  datapointResolvers,
  situationAnalysisResolvers,
  analysisResolvers,
  analysisDatapointResolvers,
  reportFigureResolvers,
  webhookResolvers,
  groundResolvers,
  conversationResolvers,
  taskResolvers,
  metricsResolvers,
  briefResolvers,
  decisionResolvers,
];

/**
 * Every Mutation field refuses an API key without the `full` scope before its
 * own resolver runs (ADR-0027).
 */
export const resolvers: IResolvers[] = guardMutationsForReadOnlyKeys(resolverModules);
