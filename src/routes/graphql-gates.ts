/**
 * What runs on `/graphql` before Apollo sees the request.
 *
 * Every check that needs no body runs before the body is read:
 *
 *   1. rate limit per client address (no auth lookup yet);
 *   2. auth, once per request (the GraphQL context reuses it), then the rate
 *      limit per caller;
 *   3. multipart (file upload) requests: anonymous → 401, a pending account
 *      or a read-only API key → 403, before graphql-upload reads a file;
 *   4. the file limits (graphql-upload) and the JSON limit, which depends on
 *      the caller: an anonymous body is small, a signed-in one may be large.
 *
 * Limits and their reasons: utils/upload-policy.ts and utils/rate-limit.ts.
 */

import express, { type NextFunction, type Request, type RequestHandler, type Response } from "express";
import graphqlUploadExpress from "graphql-upload/graphqlUploadExpress.mjs";
import { isApprovedRole } from "../utils/auth-guard.js";
import { resolveRequestAuthOnce } from "../utils/request-auth.js";
import { keyCanWrite, READ_ONLY_KEY_MESSAGE } from "../utils/api-key-scopes.js";
import { graphqlCallerLimit, preAuthLimit, refuseGraphql } from "../utils/rate-limit.js";
import { GRAPHQL_JSON_LIMITS, GRAPHQL_UPLOAD_LIMITS } from "../utils/upload-policy.js";

function graphqlError(
  res: Response,
  status: number,
  code: string,
  message: string,
  subCode?: string,
): void {
  res
    .status(status)
    .json({ errors: [{ message, extensions: { code, ...(subCode ? { subCode } : {}) } }] });
}

/** Step 3: only approved callers may send files. */
async function multipartGate(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (!req.is("multipart/form-data")) return next();
  try {
    const { user, keyScopes } = await resolveRequestAuthOnce(req);
    if (!user) {
      graphqlError(res, 401, "UNAUTHENTICATED", "You must be logged in to upload files");
      return;
    }
    if (!isApprovedRole(user.role)) {
      graphqlError(
        res,
        403,
        "FORBIDDEN",
        "Your account is awaiting admin approval. You'll be able to upload files once an admin has approved you.",
      );
      return;
    }
    // A file upload is always a write: refuse a key without the `full`
    // scope before a file is read (ADR-0027).
    if (!keyCanWrite(keyScopes)) {
      graphqlError(res, 403, "FORBIDDEN", READ_ONLY_KEY_MESSAGE, "READ_ONLY_KEY");
      return;
    }
    next();
  } catch (err) {
    next(err);
  }
}

const anonymousJson = express.json({ limit: GRAPHQL_JSON_LIMITS.anonymous });
const authenticatedJson = express.json({ limit: GRAPHQL_JSON_LIMITS.authenticated });

/** Step 4, JSON: the body limit for this caller. */
async function jsonByCaller(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { user } = await resolveRequestAuthOnce(req);
    (user ? authenticatedJson : anonymousJson)(req, res, next);
  } catch (err) {
    next(err);
  }
}

/** The handlers to mount on `/graphql` ahead of Apollo's `expressMiddleware`. */
export function graphqlGates(): RequestHandler[] {
  return [
    preAuthLimit("graphql", refuseGraphql),
    graphqlCallerLimit(),
    multipartGate,
    graphqlUploadExpress({
      maxFileSize: GRAPHQL_UPLOAD_LIMITS.maxFileBytes,
      maxFiles: GRAPHQL_UPLOAD_LIMITS.maxFiles,
    }),
    jsonByCaller,
  ];
}
