-- Mascote 012: indicator definition versions — changing what an indicator measures starts a new history,
-- so old values are never shown (or compared) as values of the new definition.
ALTER TABLE indicators ADD COLUMN definition_version int NOT NULL DEFAULT 1;
ALTER TABLE indicator_snapshots ADD COLUMN definition_version int NOT NULL DEFAULT 1;
CREATE INDEX indicator_snapshots_ver_idx ON indicator_snapshots (indicator_id, definition_version, captured_at DESC);
