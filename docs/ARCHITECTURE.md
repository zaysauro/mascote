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

## Fluxo de uma tarefa (Task Engine, Fase 3)
1. `POST /api/tasks` cria tarefa `objective` (pending). Ações de nível ≥3 vindas do chat viram tarefas `action`.
2. O worker (`python -m app.worker`, N réplicas) reivindica tarefas via `muse_claim_tasks` (SECURITY DEFINER,
   `FOR UPDATE SKIP LOCKED`, entre tenants ativos) e processa cada uma dentro de `tenant_tx` do seu tenant.
3. Objetivo: loop LLM → ferramentas com o estado completo (mensagens + chamadas pendentes) salvo em
   `tasks.state` após cada passo; cada passo vira uma linha em `task_steps`. Máx. 12 chamadas ao LLM.
4. Ferramenta de nível ≥3 (ou acima do nível do agente) → estado salvo, `waiting_approval`. A aprovação
   marca **aquela** chamada pendente com `approved_by` e reenfileira; o worker retoma do ponto exato.
5. Toda execução roda como o solicitante (permissões rechecadas no momento da execução). Ferramentas
   internas recebem a chave de idempotência `<tarefa>:<chamada>` → replays não duplicam efeitos.
6. Falhas: retry com backoff exponencial até `max_attempts`; o reaper devolve à fila tarefas de workers
   mortos (lock expirado). `POST /api/tasks/{id}/retry` reabre tarefas falhas.

## Automation & Notification Engine (Fase 4)
Roda no mesmo processo do worker, a cada ciclo (`app/automation/engine.py::tick`):
1. **Agendamentos** — cron de 5 campos no fuso do tenant (`app/automation/cron.py`, sem dependências; DST tratado).
   Cada horário gera no máximo uma execução (índice único por automação+horário); horários perdidos
   com o worker parado viram uma única execução, nunca uma rajada.
2. **Eventos** — triggers do banco gravam `events` (tarefa concluída/falhou/aguardando aprovação, integração
   fora do ar, falha de notificação). Eventos gerados por saídas de automações nunca disparam automações.
3. **Webhooks** — `POST /api/hooks/{id}` com token (só o hash sha256 é guardado), payload ≤ 64 KB, rate limit.
4. **Execuções** — como o **criador** (permissões rechecadas; criador sem permissão → automação pausada),
   intervalo mínimo, condições (payload ou capacidade de leitura nível 1 de um conector), ação:
   criar tarefa-objetivo (Task Engine; dados do gatilho anexados como bloco de dados) ou notificar.
   Retentativas com backoff (3x).
5. **Entrega** — painel: imediata. Externos (WhatsApp/e-mail): horário de silêncio (exceto crítica),
   limite por destinatário/hora, WhatsApp via conector Evolution (dry-run por padrão → `simulated`),
   e-mail só em simulação. Falhas: 3 tentativas com backoff → `failed` (gera evento).
Automações que enviam por canal externo exigem aprovação (`tasks.approve`); editar gatilho, condições
ou ação zera a aprovação e transfere a autoria para quem editou.

## BI: indicadores, relatórios e monitoramento (Fase 5)
- **Indicador** = definição (integração + capacidade de leitura nível 1 + parâmetros + caminho numérico
  no resultado, unidade, direção boa, alerta opcional, cron de atualização ≥15 min, idade máxima).
  Cada leitura grava um **snapshot** append-only (`indicator_snapshots`: valor, fonte, período,
  `captured_at`, fictício, alerta). Todo número exibido vem de um snapshot; acima de `max_age_minutes`
  o valor sai marcado `stale` e a UI mostra "Desatualizado". Indicadores provisionados nascem **sem
  valor** — o primeiro número vem da primeira leitura real.
- Atualização agendada roda no worker como o **criador** (permissões e `allowed_departments` reavaliados
  a cada leitura via `connectors/access.read_capability`); atualização manual roda como quem clicou.
  Falha de conector é registrada em `last_error`; o último valor real permanece, com sua data.
- Ao **entrar** em alerta, o indicador emite o evento `indicator.alert` (uma vez por entrada), que
  automações por evento podem usar — com o mesmo escopo de departamento dos eventos de tarefa.
- **Relatório** = lista de indicadores (≤30) + análise opcional por IA. A geração (worker) usa apenas
  snapshots existentes, calcula variação vs. ~24 h antes, e monta Markdown/CSV (CSV protegido contra
  injeção de fórmula). A análise recebe só as linhas calculadas, escapadas dentro de `<report_data>`,
  com instrução de não criar números; é rotulada "gerada por IA".
- Agendamento de relatório = automação com ação `report` (cron, evento ou webhook). Envio externo exige
  aprovação por outra pessoa, como na Fase 4. O destinatário recebe notificação com link interno
  `/relatorios/execucoes/{id}` e pode abrir aquela execução.
- **Monitoramento** (`monitoring.read`): chamadas de LLM (custo, tokens, latência p50/p95, por dia e por
  modelo), ferramentas, tarefas, automações, notificações, saúde de integrações, indicadores e worker —
  tudo agregado das tabelas de auditoria/medição existentes, sem estimativas.
