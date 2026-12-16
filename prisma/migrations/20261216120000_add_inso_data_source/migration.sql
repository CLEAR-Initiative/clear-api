INSERT INTO "data_sources" ("id", "name", "type", "is_active", "url_info", "updated_at")
SELECT 'inso', 'inso', 'email', true, 'https://ngosafety.org/', now()
WHERE NOT EXISTS (SELECT 1 FROM "data_sources" WHERE "name" = 'inso');
