-- Mascote 007: sequences created after 003 were not usable by mascote_app. Grant them, and make
-- future sequences usable by default (tables still need explicit, least-privilege grants).
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO mascote_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE ON SEQUENCES TO mascote_app;
