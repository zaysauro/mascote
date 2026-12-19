# Roadmap

- **Fase 1 — Foundation** ✅ estrutura, banco/migrations, auth, multi-tenancy (RLS), RBAC, auditoria, dashboard.
- **Fase 2 — AI Core** 🟡 provedores (Claude/Ollama/mock) ✅, assistente executivo e de gestores ✅,
  memória textual ✅, histórico ✅ · pendente: embeddings/pgvector, gestão de agentes pela UI.
- **Fase 3 — Task Engine** ✅ worker assíncrono (Postgres SKIP LOCKED, reaper, retries com backoff),
  tarefas por objetivo com planejamento multi-etapas, pausa para aprovação no meio do plano e retomada,
  idempotência por passo, conectores Google/REST/PostgreSQL/MCP, credenciais cifradas pela UI/API.
- **Fase 4 — Automation** ✅ rotinas (cron por tenant/timezone), gatilhos por evento e webhook, condições,
  retry, idempotência, entrega de notificações (painel/WhatsApp/e-mail simulado), horário de silêncio e
  limite de frequência, aprovação para canais externos · pendente: envio real de e-mail (SMTP) quando autorizado.
- **Fase 5 — BI** ✅ indicadores com histórico e alertas, relatórios (manuais/agendados, MD/CSV, análise por IA), monitoramento.
- **Fase 6 — White Label** ✅ branding, console da plataforma, onboarding com convite, domínios próprios, perfis, usuários e assistentes pela UI, primeiros passos.
- **Fase 7 — Hardening** ✅ DNS rebinding e tetos de resposta, papel de banco do console, MFA de operadores, rotação de chaves, limite compartilhado, reverificação de domínios, observabilidade, índices, backup/restauração cifrados testados, Docker endurecido (não executado: Docker ausente).

## Depois do MVP
MFA para usuários das empresas, política de retenção (exige decisão sobre exclusão de dados), embeddings/busca híbrida, OAuth Google pela UI, SMTP real quando autorizado, pentest externo, validação dos contêineres em um host com Docker.
