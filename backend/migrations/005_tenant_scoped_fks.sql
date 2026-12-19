-- Mascote 005: tenant-scoped foreign keys. Postgres FK checks bypass RLS, so a single-column FK
-- would let a row in tenant A reference an id from tenant B. Every FK becomes (tenant_id, col).

DO $$
DECLARE
  parent text;
  r record;
BEGIN
  FOREACH parent IN ARRAY ARRAY['departments','users','roles','agents','conversations','tasks','documents'] LOOP
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I UNIQUE (tenant_id, id)', parent, parent || '_tenant_id_key');
  END LOOP;

  FOR r IN SELECT * FROM (VALUES
      ('departments','manager_user_id','users','departments_manager_fk'),
      ('users','department_id','departments',NULL),
      ('user_roles','user_id','users',NULL), ('user_roles','role_id','roles',NULL),
      ('sessions','user_id','users',NULL),
      ('agents','department_id','departments',NULL), ('agents','owner_user_id','users',NULL),
      ('conversations','user_id','users',NULL), ('conversations','agent_id','agents',NULL),
      ('messages','conversation_id','conversations',NULL),
      ('tasks','requested_by','users',NULL), ('tasks','assigned_agent_id','agents',NULL),
      ('tasks','assignee_user_id','users',NULL), ('tasks','department_id','departments',NULL),
      ('tasks','approved_by','users',NULL),
      ('task_events','task_id','tasks',NULL),
      ('documents','department_id','departments',NULL), ('documents','supersedes_id','documents',NULL),
      ('documents','created_by','users',NULL),
      ('notifications','recipient_user_id','users',NULL), ('notifications','task_id','tasks',NULL)
    ) AS v(tbl, col, ref, old_name)
  LOOP
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT IF EXISTS %I', r.tbl, coalesce(r.old_name, r.tbl || '_' || r.col || '_fkey'));
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (tenant_id, %I) REFERENCES %I (tenant_id, id)',
                   r.tbl, r.tbl || '_' || r.col || '_tfk', r.col, r.ref);
  END LOOP;
END $$;

-- Dedup is decided by the app among documents the writer can see; a unique index here would leak
-- the existence of hidden documents through constraint errors.
DROP INDEX IF EXISTS documents_dedup_idx;
CREATE INDEX documents_hash_idx ON documents (tenant_id, content_hash) WHERE is_current;
