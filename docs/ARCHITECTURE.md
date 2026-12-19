# Arquitetura

```
 Browser ──► web (Next.js) ──/api rewrite──► api (FastAPI, role muse_app) ──► PostgreSQL 17 + pgvector
                                                   │                                (RLS por tenant)
                                                   ├─► AI providers: Claude (SDK oficial) · Ollama · mock
                                                   └─► Integration Gateway: demo · monday · WhatsApp (Evolution) · …
```

## Módulos (mapa da proposta → código)
| Módulo proposto | Implementação | Estado |
|---|---|---|
| Tenant Manager | `services/provisioning.py` (spec → tenant), `tenants` | Fase 1 ✅ (CLI) |
| Authentication & RBAC | `api/deps.py`, `core/security.py`, `core/permissions.py`, `sessions` | ✅ |
| Executive / Manager Assistants | `agents` (kind executive/manager/specialist) + `ai/executor.py` | ✅ base |
| Agent Orchestrator | `ai/executor.py` (loop de ferramentas, limites, aprovações) | ✅ base |
| Organization Memory | `services/memory.py`, `documents` (FTS + trigram; coluna `embedding` pronta) | ✅ texto · ⏳ semântica |
| Integration Gateway | `connectors/` (contrato `Connector`, capabilities com nível) | ✅ estrutura |
| Task Engine | `services/tasks.py` (máquina de estados, eventos, idempotência) | ✅ síncrono · ⏳ workers |
| Automation Engine | — | ⏳ Fase 4 |
| Notification Engine | `notifications` (outbox independente de canal) | ✅ outbox · ⏳ entrega |
| Reporting Engine | — | ⏳ Fase 5 |
| Audit Center | `audit_log` (append-only), `llm_calls`, `tool_calls` | ✅ |
| White Label Manager | `tenants.branding`, `/api/settings/branding`, CSS vars no web | ✅ |

## Decisões
- **SQL direto (psycopg 3) + migrations SQL**: RLS, grants e políticas ficam explícitos e testáveis; sem ORM.
- **Isolamento por RLS em schema compartilhado** (ver MULTI_TENANCY.md) — escala para centenas de tenants
  com um banco; tenants grandes podem migrar para banco dedicado sem mudar código (só a URL).
- **Sem Redis / sem framework de agentes**: rate limit em memória (1 réplica) e loop de ferramentas próprio
  (precisamos de aprovação humana e auditoria por chamada → loop manual). Fila futura: Postgres
  (`SELECT … FOR UPDATE SKIP LOCKED`) antes de considerar broker externo.
- **Transações curtas**: nenhuma transação fica aberta durante chamada ao LLM.
- **Provedor por tenant/agente**: `tenants.ai_config` e `agents.provider/model` sobrepõem o padrão global.
- **Claude**: `claude-opus-5-5`, esforço `medium`, fallback server-side de recusa habilitado
  (`server-side-fallback-2026-07-01`, `fallbacks="default"`).

## Fluxo de um turno do assistente
1. Resolve agente (executivo só com `assistant.executive`; gestor só do próprio departamento).
2. Ferramentas oferecidas = `agent.tools` ∩ ferramentas permitidas ao usuário.
3. Loop (máx. 6 passos): LLM → tool_use → verificação de nível → execução ou tarefa `waiting_approval`.
4. Resultados envoltos em `<tool_output>` (dado, não instrução) + detector de injeção → auditoria.
5. Grava mensagens, `llm_calls` (tokens/custo/latência), `tool_calls`, `audit_log`.
