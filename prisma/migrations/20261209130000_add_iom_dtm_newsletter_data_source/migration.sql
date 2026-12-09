INSERT INTO "data_sources" ("id", "name", "type", "is_active", "url_info", "updated_at")
SELECT 'iom-dtm-newsletter', 'iom-dtm-newsletter', 'email', true, 'https://iom.us4.list-manage.com/subscribe?u=08ea1fcd06d54dbae76c0aead&id=60e90a5a16', now()
WHERE NOT EXISTS (SELECT 1 FROM "data_sources" WHERE "name" = 'iom-dtm-newsletter');
