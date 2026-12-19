-- Mascote 002: AI core — agents, conversations, tasks, memory, integrations, LLM metering.

CREATE TABLE agents (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  name            text NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('executive','manager','specialist')),
  department_id   uuid REFERENCES departments(id),
  owner_user_id   uuid REFERENCES users(id),
  -- Highest autonomy level this agent may execute without approval (1..4).
  autonomy_level  int NOT NULL DEFAULT 1 CHECK (autonomy_level BETWEEN 1 AND 4),
  tools           text[] NOT NULL DEFAULT '{}',     -- allow-list of tool names
  instructions    text NOT NULL DEFAULT '',
  provider        text,                            -- NULL = tenant default
  model           text,
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);

CREATE TABLE conversations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  user_id     uuid NOT NULL REFERENCES users(id),
  agent_id    uuid NOT NULL REFERENCES agents(id),
  title       text NOT NULL DEFAULT 'Nova conversa',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX conversations_user_idx ON conversations (tenant_id, user_id, updated_at DESC);

CREATE TABLE messages (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  conversation_id  uuid NOT NULL REFERENCES conversations(id),
  role             text NOT NULL CHECK (role IN ('user','assistant')),
  content          text NOT NULL,
  tool_calls       jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_conv_idx ON messages (conversation_id, created_at);

CREATE TABLE tasks (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants(id),
  title              text NOT NULL,
  description        text NOT NULL DEFAULT '',
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN
                       ('pending','planning','running','waiting_approval','completed','failed','cancelled')),
  autonomy_level     int NOT NULL DEFAULT 2 CHECK (autonomy_level BETWEEN 1 AND 4),
  requested_by       uuid REFERENCES users(id),
  assigned_agent_id  uuid REFERENCES agents(id),
  assignee_user_id   uuid REFERENCES users(id),
  department_id      uuid REFERENCES departments(id),
  action             jsonb,          -- tool call to execute once approved {tool, input}
  plan               jsonb,
  result             jsonb,
  error              text,
  approved_by        uuid REFERENCES users(id),
  approved_at        timestamptz,
  idempotency_key    text,
  due_at             timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);
CREATE INDEX tasks_status_idx ON tasks (tenant_id, status);

CREATE TABLE task_events (
  id         bigserial PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  task_id    uuid NOT NULL REFERENCES tasks(id),
  at         timestamptz NOT NULL DEFAULT now(),
  from_status text,
  to_status  text NOT NULL,
  actor      text NOT NULL,
  note       text NOT NULL DEFAULT ''
);

-- Organization memory. Access control is evaluated in the retrieval query
-- (services/memory.py), on top of tenant RLS.
CREATE TABLE documents (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  title          text NOT NULL,
  content        text NOT NULL,
  content_hash   text NOT NULL,                  -- dedup within tenant
  department_id  uuid REFERENCES departments(id),
  visibility     text NOT NULL DEFAULT 'tenant' CHECK (visibility IN ('tenant','department','restricted')),
  allowed_user_ids uuid[] NOT NULL DEFAULT '{}', -- for visibility = restricted
  source         text NOT NULL DEFAULT 'manual',
  version        int NOT NULL DEFAULT 1,
  supersedes_id  uuid REFERENCES documents(id),
  is_current     boolean NOT NULL DEFAULT true,
  created_by     uuid REFERENCES users(id),
  embedding      vector(768),                    -- filled when an embedding provider is configured
  tsv            tsvector GENERATED ALWAYS AS
                   (setweight(to_tsvector('simple', coalesce(title,'')), 'A') ||
                    setweight(to_tsvector('simple', coalesce(content,'')), 'B')) STORED,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX documents_dedup_idx ON documents (tenant_id, content_hash) WHERE is_current;
CREATE INDEX documents_tsv_idx ON documents USING gin (tsv);
CREATE INDEX documents_title_trgm_idx ON documents USING gin (title gin_trgm_ops);

CREATE TABLE integrations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  kind            text NOT NULL,          -- connector type: demo_business, monday, google, whatsapp_evolution, rest, mcp
  name            text NOT NULL,
  enabled         boolean NOT NULL DEFAULT true,
  config          jsonb NOT NULL DEFAULT '{}'::jsonb,  -- non-secret settings
  secret_enc      bytea,                               -- Fernet-encrypted credentials
  status          text NOT NULL DEFAULT 'unknown' CHECK (status IN ('unknown','healthy','degraded','down','unconfigured')),
  last_check_at   timestamptz,
  last_error      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);

CREATE TABLE llm_calls (
  id             bigserial PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  at             timestamptz NOT NULL DEFAULT now(),
  user_id        uuid,
  agent_id       uuid,
  conversation_id uuid,
  provider       text NOT NULL,
  model          text NOT NULL,
  input_tokens   int NOT NULL DEFAULT 0,
  output_tokens  int NOT NULL DEFAULT 0,
  cost_usd       numeric(12,6) NOT NULL DEFAULT 0,
  latency_ms     int NOT NULL DEFAULT 0,
  ok             boolean NOT NULL DEFAULT true,
  error          text
);
CREATE INDEX llm_calls_tenant_at_idx ON llm_calls (tenant_id, at DESC);

CREATE TABLE tool_calls (
  id           bigserial PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  at           timestamptz NOT NULL DEFAULT now(),
  user_id      uuid,
  agent_id     uuid,
  conversation_id uuid,
  tool         text NOT NULL,
  level        int NOT NULL,
  input        jsonb NOT NULL DEFAULT '{}'::jsonb,
  outcome      text NOT NULL CHECK (outcome IN ('success','denied','error','pending_approval')),
  source       text,
  latency_ms   int NOT NULL DEFAULT 0,
  error        text
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['agents','conversations','messages','tasks','task_events','documents',
                           'integrations','llm_calls','tool_calls'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
                     USING (tenant_id = mascote_current_tenant())
                     WITH CHECK (tenant_id = mascote_current_tenant())$p$, t);
  END LOOP;
END $$;
