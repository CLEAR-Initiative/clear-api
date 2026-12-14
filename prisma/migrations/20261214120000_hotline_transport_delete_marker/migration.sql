-- Hotline transport-deletion marker (clear #1991). Twilio keeps its own copy
-- of every hotline message — the sender's real phone number next to the text
-- and media — until we delete it through its API. These columns record that
-- the transport's copy is gone, so a failed delete can be retried.
ALTER TABLE "ground_messages"
  ADD COLUMN "transport_deleted_at" TIMESTAMP(3),
  ADD COLUMN "transport_delete_error" TEXT;

-- The sweeper reads "oldest hotline message whose transport copy is still
-- there", so the index leads on the marker and orders by age.
CREATE INDEX "ground_messages_transport_deleted_at_created_at_idx"
  ON "ground_messages" ("transport_deleted_at", "created_at");
