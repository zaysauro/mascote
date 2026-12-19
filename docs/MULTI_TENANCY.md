# Multi-tenancy

- Schema compartilhado; toda entidade de negócio tem `tenant_id NOT NULL`.
- **RLS FORCE** em todas as tabelas com `tenant_id` e em `tenants`; policy
  `tenant_id = mascote_current_tenant()` para leitura **e** escrita (`WITH CHECK`).
- `mascote_current_tenant()` lê `app.tenant_id` (definido por transação com `set_config(..., true)`).
  Sem contexto → NULL → nenhuma linha (falha fechada).
- A API usa a role `mascote_app`: `NOSUPERUSER NOBYPASSRLS`, não é dona das tabelas, sem `DELETE`
  (exceto `user_roles`), `audit_log`/`llm_calls`/`tool_calls`/`task_events` só `INSERT/SELECT`.
- Funções `SECURITY DEFINER` (todas com `search_path` fixo, EXECUTE só para `mascote_app`), cada uma
  expondo o mínimo:
  - `mascote_resolve_tenant(slug)` (login): id, nome, branding, locale e timezone de tenants ativos.
  - fila de tarefas (`mascote_claim_tasks`, `mascote_release_task`, `mascote_heartbeat_task`, `mascote_reap_stale_tasks`):
    só (tenant_id, task_id) e colunas de fila.
  - `mascote_tenants_with_work(kind)`: só **quais** tenants ativos têm trabalho pendente (agendamentos, eventos,
    execuções, notificações, indicadores a atualizar, relatórios na fila; ordem aleatória, LIMIT 200). Toda leitura e escrita seguinte ocorre em `tenant_tx` do tenant (RLS).
  - `mascote_resolve_hook(automation_id)` (webhook público): tenant de uma automação de webhook habilitada;
    o token é verificado depois, dentro do contexto RLS do tenant.
  - Console da plataforma (013): `mascote_platform_*` — login/sessões/auditoria de operadores, lista de
    empresas **só com metadados** (contagens e datas), criação de tenant, suspensão/reativação. As tabelas
    `platform_operators/sessions/audit` não têm nenhum grant para `mascote_app`.
  - `mascote_resolve_invite(token_hash)`: tenant de um convite válido (o resto é lido no contexto RLS).
  - `mascote_resolve_tenant_by_host(host)` e `mascote_domain_taken(domain, tenant)`: domínio próprio verificado
    → tenant (para o login); se um domínio já está verificado por outra empresa.
- **Suspensão de empresa**: `tenants.is_active=false` revoga as sessões, bloqueia login e convites, a API
  recusa sessões existentes e o worker deixa de processar o tenant (filas e descoberta filtram ativos).
- Eventos (`events`) são gravados por triggers do banco na mesma transação e no mesmo tenant da mudança.
- Provisionamento: pelo script (`scripts/seed_demo.py`, role administradora) ou pelo console da plataforma,
  em que só a linha do tenant é criada por função definer e todo o conteúdo é gravado como `mascote_app`
  dentro do contexto RLS do novo tenant (`provision_contents`).
- Credenciais de integração: por linha de `integrations`, cifradas (Fernet, `MASCOTE_CREDENTIALS_KEY`).
- Memória, conversas, tarefas, agentes, branding e integrações são por tenant.

## Testes de isolamento (`tests/test_isolation.py`)
sem contexto não vê nada · contexto A não vê B · escrita com tenant_id de B bloqueada ·
audit append-only · token de A não acessa documentos/conversas de B.

## Configurar uma nova empresa
Pelo **Console da plataforma** (`/plataforma`): nome, identificador, fuso, identidade visual, departamentos,
modelo (padrão = assistente executivo + um por departamento) e proprietário, que recebe um link de convite
de uso único (72 h). Ou por script: um spec como em `seeds/demo_tenants.py` + `provision_tenant(admin_url, spec)`.
Operadores são criados por quem instala: `uv run python -m scripts.create_operator <email> "<nome>"`.
Nenhuma alteração de código-fonte é necessária.
