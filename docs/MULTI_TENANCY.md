# Multi-tenancy

- Schema compartilhado; toda entidade de negócio tem `tenant_id NOT NULL`.
- **RLS FORCE** em todas as tabelas com `tenant_id` e em `tenants`; policy
  `tenant_id = muse_current_tenant()` para leitura **e** escrita (`WITH CHECK`).
- `muse_current_tenant()` lê `app.tenant_id` (definido por transação com `set_config(..., true)`).
  Sem contexto → NULL → nenhuma linha (falha fechada).
- A API usa a role `muse_app`: `NOSUPERUSER NOBYPASSRLS`, não é dona das tabelas, sem `DELETE`
  (exceto `user_roles`), `audit_log`/`llm_calls`/`tool_calls`/`task_events` só `INSERT/SELECT`.
- Funções `SECURITY DEFINER` (todas com `search_path` fixo, EXECUTE só para `muse_app`), cada uma
  expondo o mínimo:
  - `muse_resolve_tenant(slug)` (login): id, nome, branding, locale e timezone de tenants ativos.
  - fila de tarefas (`muse_claim_tasks`, `muse_release_task`, `muse_heartbeat_task`, `muse_reap_stale_tasks`):
    só (tenant_id, task_id) e colunas de fila.
  - `muse_tenants_with_work(kind)`: só **quais** tenants ativos têm trabalho pendente (agendamentos, eventos,
    execuções, notificações, indicadores a atualizar, relatórios na fila; ordem aleatória, LIMIT 200). Toda leitura e escrita seguinte ocorre em `tenant_tx` do tenant (RLS).
  - `muse_resolve_hook(automation_id)` (webhook público): tenant de uma automação de webhook habilitada;
    o token é verificado depois, dentro do contexto RLS do tenant.
- Eventos (`events`) são gravados por triggers do banco na mesma transação e no mesmo tenant da mudança.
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
