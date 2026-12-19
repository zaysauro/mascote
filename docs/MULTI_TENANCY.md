# Multi-tenancy

- Schema compartilhado; toda entidade de negócio tem `tenant_id NOT NULL`.
- **RLS FORCE** em todas as tabelas com `tenant_id` e em `tenants`; policy
  `tenant_id = muse_current_tenant()` para leitura **e** escrita (`WITH CHECK`).
- `muse_current_tenant()` lê `app.tenant_id` (definido por transação com `set_config(..., true)`).
  Sem contexto → NULL → nenhuma linha (falha fechada).
- A API usa a role `muse_app`: `NOSUPERUSER NOBYPASSRLS`, não é dona das tabelas, sem `DELETE`
  (exceto `user_roles`), `audit_log`/`llm_calls`/`tool_calls`/`task_events` só `INSERT/SELECT`.
- Única função `SECURITY DEFINER`: `muse_resolve_tenant(slug)` (tela de login) — expõe só
  id, nome, branding, locale e timezone de tenants ativos.
- Provisionamento (`scripts/seed_demo.py`, `services/provisioning.py`) roda com a role administradora,
  fora da API.
- Credenciais de integração: por linha de `integrations`, cifradas (Fernet, `MUSE_CREDENTIALS_KEY`).
- Memória, conversas, tarefas, agentes, branding e integrações são por tenant.

## Testes de isolamento (`tests/test_isolation.py`)
sem contexto não vê nada · contexto A não vê B · escrita com tenant_id de B bloqueada ·
audit append-only · token de A não acessa documentos/conversas de B.

## Configurar uma nova empresa
Escreva um spec (como em `seeds/demo_tenants.py`) e chame `provision_tenant(admin_url, spec)`.
Nenhuma alteração de código-fonte é necessária.
