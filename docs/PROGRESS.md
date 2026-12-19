# Progresso

## 2026-12-18 — Incremento 1 (Fase 1 completa + base das Fases 2/3)
**Funciona localmente, com dados fictícios:** login white label por empresa, dashboard com 14 módulos
(dados reais da API; módulos das Fases 4/5 com estado vazio honesto), assistente executivo e de
gestores com ferramentas, aprovações de nível 3, memória organizacional com ACL, auditoria completa,
métricas de tokens/custo/latência, configuração white label ao vivo.

**Testes:** 33 testes automatizados (isolamento RLS, auth, RBAC, assistente, aprovações, memória,
conectores, regressões de segurança) — `cd backend && uv run pytest -q`. Validação manual no
navegador: login, overview, chat com fontes consultadas.

**Agentes usados:** Frontend Engineer (construiu `web/`), Security Engineer (revisão independente:
3 altas, 2 médias, 4 baixas — todas corrigidas, ver SECURITY.md). Backend, IA, integrações, QA e
documentação: orquestrador.

**Limitações conhecidas**
- Docker Compose escrito mas **não testado** (Docker não está instalado nesta máquina).
- Provedor `anthropic` implementado mas não exercitado contra a API real (sem credenciais nesta sessão);
  o padrão é `mock`. Ollama idem.
- Busca semântica (pgvector) ainda não ativa: coluna `embedding` existe, falta provedor de embeddings.
- Automation/Reporting não iniciados.
- Rate limit em memória (1 réplica).

## 2026-12-18 — Incremento 2 (Fase 3: Task Engine + conectores)
- Worker assíncrono em Postgres (SKIP LOCKED, heartbeat, reaper, backoff), tarefas por objetivo com
  plano multi-etapas, pausa/retomada em aprovações, idempotência por passo, detalhe com passos e histórico.
- Conectores `google_workspace`, `rest_api`, `postgres_sql`, `mcp`; ferramentas dinâmicas por integração
  com allow-list por departamento; gestão de integrações e credenciais (somente escrita) pela API/UI.
- Migrations 006 (task engine) e 007 (grants de sequências). Testes: ver relatório da fase.
- Validado no navegador: tarefa criada pela UI, executada pelo worker real, pausada no envio (nível 3),
  aprovada e concluída.

## Próximas tarefas (ordem sugerida)
1. Automation Engine (Fase 4): rotinas por timezone do tenant que criam tarefas no worker.
2. OAuth Google pela UI (hoje o segredo é colado como JSON); webhooks de entrada (REST/CRM).
3. Embeddings (Ollama `nomic-embed-text` 768d) e busca híbrida.
4. CRUD de agentes/perfis pela UI; onboarding de tenant.
