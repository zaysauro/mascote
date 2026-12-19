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
- Task Engine síncrono; sem worker/filas; Automation/Reporting não iniciados.
- Rate limit em memória (1 réplica).

## Próximas tarefas (ordem sugerida)
1. Worker assíncrono em Postgres (`SKIP LOCKED`) + retomada de tarefas (Fase 3).
2. Gestão de credenciais de integração cifradas pela UI/API + conectores Google e REST/CRM + MCP.
3. Embeddings (Ollama `nomic-embed-text` 768d) e busca híbrida.
4. Automation Engine: rotinas por timezone do tenant, gatilhos, deduplicação, entrega de notificações.
5. CRUD de agentes/perfis pela UI; onboarding de tenant.
