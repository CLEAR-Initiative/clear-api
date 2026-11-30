-- Relevance of a Signal (Exponential #1612): the Jev relevance (0 to 1) the
-- pipeline's drain computed when it classified the Signal. Null means not
-- classified, never 0. Expand-only: existing rows stay null.

-- A nullable column with no default: a catalogue change, no table rewrite.
ALTER TABLE "signals" ADD COLUMN "relevance" DOUBLE PRECISION;

-- Added NOT VALID, then validated: the plain form would scan "signals" under
-- an ACCESS EXCLUSIVE lock; VALIDATE CONSTRAINT scans it while writes go on.
ALTER TABLE "signals"
    ADD CONSTRAINT "signals_relevance_range"
        CHECK ("relevance" IS NULL OR ("relevance" >= 0 AND "relevance" <= 1)) NOT VALID;

ALTER TABLE "signals" VALIDATE CONSTRAINT "signals_relevance_range";
