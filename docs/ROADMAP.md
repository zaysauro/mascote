# Roadmap

- **Fase 1 — Foundation** ✅ estrutura, banco/migrations, auth, multi-tenancy (RLS), RBAC, auditoria, dashboard.
- **Fase 2 — AI Core** 🟡 provedores (Claude/Ollama/mock) ✅, assistente executivo e de gestores ✅,
  memória textual ✅, histórico ✅ · pendente: embeddings/pgvector, gestão de agentes pela UI.
- **Fase 3 — Task Engine** 🟡 máquina de estados/aprovações ✅ · pendente: worker assíncrono
  (Postgres SKIP LOCKED), planejamento multi-etapas, retomada, MCP, Google, REST/CRM, gestão de credenciais.
- **Fase 4 — Automation** ⏳ rotinas (cron por tenant/timezone), gatilhos, condições, retry, idempotência,
  entrega de notificações (dashboard/WhatsApp/email), controle de frequência.
- **Fase 5 — BI** ⏳ relatórios agendados, indicadores consolidados, monitoramento.
- **Fase 6 — White Label** 🟡 branding por tenant ✅ · pendente: onboarding de tenant pela UI, domínios.
- **Fase 7 — Hardening** ⏳ ver pendências em SECURITY.md, performance, observabilidade, backup.
