-- Irreversible. The display name is recoverable for export-uploaded rows
-- from the original _chat.txt the uploader still holds; it never existed
-- for live-captured rows.
ALTER TABLE "ground_messages" DROP COLUMN "sender_name";
