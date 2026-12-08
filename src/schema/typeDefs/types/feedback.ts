import { gql } from "graphql-tag";

export const feedbackTypeDef = gql`
  """User feedback on a signal, event, or crisis — rating and optional text."""
  type UserFeedback {
    id: String!
    user: User!
    event: Event
    signal: Signal
    crisis: Crisis
    """Rating from 1 to 5."""
    rating: Int!
    """
    Optional textual feedback. From the app's "Issues" form it holds the
    ticked reasons, then \` | \`, then the comment, for example
    \`not_relevant, inaccurate | Too vague\`. The reasons are
    \`not_relevant\`, \`already_known\`, \`wrong_area\`, \`wrong_severity\`
    and \`inaccurate\`.
    """
    text: String
    """What the feedback is about. Null only for a row with no target."""
    targetType: FeedbackTargetType
    """The id of the event, signal or crisis the feedback is about."""
    targetId: String
    createdAt: DateTime!
    updatedAt: DateTime!
  }

  """What a piece of user feedback is about."""
  enum FeedbackTargetType {
    event
    signal
    crisis
  }

  """One page of user feedback, newest first."""
  type FeedbacksPage {
    items: [UserFeedback!]!
    totalCount: Int!
    hasMore: Boolean!
  }

  """Filters for the \`feedbacks\` list. Every field is optional."""
  input FeedbacksPageInput {
    """Page size. Default 25, at most 100."""
    limit: Int
    offset: Int
    """Only feedback created at or after this time."""
    from: DateTime
    """Only feedback created at or before this time."""
    to: DateTime
    """Lowest rating to return, 1 to 5. The app stores 1 for "Issues"."""
    ratingMin: Int
    """Highest rating to return, 1 to 5. The app stores 5 for "Helpful"."""
    ratingMax: Int
    """Only feedback about this kind of thing."""
    targetType: FeedbackTargetType
    """Only feedback from this user."""
    userId: String
  }

  """A user comment on a signal, event, or crisis, with reply support."""
  type UserComment {
    id: String!
    user: User!
    event: Event
    signal: Signal
    crisis: Crisis
    comment: String!
    """Whether this comment is a reply to another comment."""
    isCommentReply: Boolean!
    """ID of the comment being replied to, if any."""
    repliedToCommentId: String
    """Users tagged in this comment."""
    tags: [CommentTag!]!
    createdAt: DateTime!
    updatedAt: DateTime!
  }

  """A tag linking a user to a comment."""
  type CommentTag {
    user: User!
    comment: UserComment!
  }
`;
