# Mascote — guia para agentes

Plataforma multi-tenant de "funcionário digital" (white label). Produto genérico: nenhuma empresa
real é dependência. Tenants de demonstração são **fictícios** (`backend/seeds/demo_tenants.py`).

## Layout
- `backend/` FastAPI + psycopg (SQL direto, sem ORM). Migrations SQL em `backend/migrations/NNN_*.sql`.
  - `app/core` config, db (`tenant_tx`, `platform_tx`), security (JWT, Fernet, TOTP), audit, permissions,
    ratelimit (memória/Postgres), observability (métricas/logs), dns_txt
  - `app/api` rotas (`routes.py`, `tasks_routes.py`, `integrations_routes.py`, `automations_routes.py`, `bi_routes.py`, `admin_routes.py`, `platform_routes.py`) e auth/RBAC (`deps.py`)
  - `app/ai` providers (anthropic/ollama/mock), tools (registro + nível de autonomia), executor
  - `app/connectors` Integration Gateway (demo_business, monday, whatsapp_evolution, google_workspace,
    rest_api, postgres_sql, mcp) + guarda SSRF (`net.py`)
  - `app/worker` Task Engine assíncrono (`engine.py`; `python -m app.worker`)
  - `app/automation` cron, agendamentos/eventos/webhooks e entrega de notificações (rodam no worker)
  - `app/bi` indicadores (snapshots, alertas) e geração de relatórios (rodam no worker)
  - `app/services` memory, tasks, provisioning, invites, domains (reverificação)
- `web/` Next.js App Router + Tailwind. Consome `docs/API_CONTRACT.md` via rewrite `/api`.
- `desktop/` app nativo Mac/Windows (Tauri 2, Rust): janela que abre o servidor da empresa; ver `desktop/README.md`.
- `docs/` arquitetura, segurança, multi-tenancy, integrações, roadmap, progresso.

## Regras invioláveis
1. Toda query de dados de tenant roda dentro de `tenant_tx(tenant_id)`; a API conecta como `mascote_app`
   (sem BYPASSRLS). Toda tabela nova com `tenant_id` precisa de RLS FORCE + policy + grants (veja 002/004).
2. Nunca levante `HTTPException` dentro de uma transação depois de gravar auditoria — ela seria revertida.
3. Permissões e níveis de autonomia são aplicados em código, nunca delegados ao prompt.
4. Ferramentas de nível ≥3 sempre viram tarefa `waiting_approval`. O modelo não altera permissões.
   A API nunca executa ações aprovadas: aprovar só reenfileira; o worker executa como o solicitante.
5. Sem credenciais reais, sem envio real de mensagens, sem nomes de empresas reais no código.
6. Nada de dados fictícios no dashboard: só o que vem da API.
7. Toda sequência/tabela nova precisa de grants para `mascote_app` (veja 007).
8. Funções da plataforma só para `mascote_platform` (via `platform_tx`), nunca para `mascote_app` (veja 014).
9. Conectores HTTP usam `self.http()` (IP fixado + tetos); nunca `httpx` direto com URL do tenant.

## Comandos
- Testes: `cd backend && uv run pytest -q` (recria o banco `mascote_test`)
- Banco: `uv run python -m scripts.bootstrap_db && uv run python -m scripts.seed_demo`
- API: `uv run uvicorn app.main:app --port 8000` · Worker: `uv run python -m app.worker` · Web: `cd web && npm run dev`

## Economia de tokens
Leia `docs/PROGRESS.md` primeiro. Busque com grep em vez de ler arquivos inteiros. Operações
determinísticas (migrations, seed, provisionamento) são scripts, não LLM.
