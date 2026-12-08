-- API key scopes (ADR-0027). Every existing key gets `full`, so no caller
-- changes: the column default fills the rows that are already there.
ALTER TABLE "api_keys" ADD COLUMN "scopes" TEXT[] NOT NULL DEFAULT ARRAY['full']::TEXT[];
