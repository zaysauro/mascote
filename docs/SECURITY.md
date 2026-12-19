# Segurança

## Níveis de autonomia (código: `core/permissions.py`, `ai/executor.py`)
| Nível | Exemplos | Regra |
|---|---|---|
| 1 Leitura | indicadores, tarefas, memória | executa se o usuário tem a permissão |
| 2 Interno | criar tarefa | executa se `agent.autonomy_level ≥ 2` |
| 3 Impacto | mensagem externa, alterar sistema | **sempre** vira tarefa `waiting_approval`; aprovar exige `tasks.approve` |
| 4 Crítico | exclusões, financeiro, permissões | aprovação com `tasks.approve_critical` **por outra pessoa** |

O modelo não tem ferramenta para alterar permissões, perfis ou o próprio nível.

## Controles implementados
- RLS multi-tenant (MULTI_TENANCY.md); role de runtime com mínimo privilégio.
- Senhas bcrypt (12 rounds); tempo constante para usuário inexistente; bloqueio após 5 falhas (15 min).
- Sessão: JWT HS256 com `sid` verificado no banco a cada requisição (revogação imediata no logout);
  cookie `httpOnly`, `SameSite=Lax`, `Secure` em produção; Bearer para clientes de API.
- RBAC por permissões; negações auditadas; criação de usuário não pode conceder permissões que o
  criador não possui (anti-escalonamento).
- Rate limit: login por IP e por conta; API por usuário; chat por usuário.
- Prompt injection: saída de ferramentas marcada como dado (`<tool_output>`), regras no system prompt,
  detector heurístico → evento `security.prompt_injection_suspected`; a defesa real é que
  permissões/aprovações estão no código.
- Memória: ACL aplicada na query de recuperação (tenant / departamento / restrito).
- Auditoria append-only; `redact()` remove chaves sensíveis (`password`, `token`, `secret`, …).
- Headers: `nosniff`, `X-Frame-Options: DENY`, `no-referrer`, `no-store`; CORS restrito.
- Validação de entrada com Pydantic (cores hex, URLs https, timezone válido, limites de tamanho).
- Produção recusa iniciar com o segredo JWT de desenvolvimento.

## Pendências (Fase 7)
Rotação de chaves, MFA, CSP no web, rate limit distribuído (múltiplas réplicas), política de retenção
automatizada, varredura de dependências, pentest, backups cifrados testados.

## Revisão de segurança #1 (2026-12-18) — corrigida
| Sev. | Achado | Correção | Teste |
|---|---|---|---|
| Alta | FKs ignoram RLS → referência a IDs de outro tenant | migration 005: FKs compostas `(tenant_id, col)`; validação de destinatário | `test_cross_tenant_foreign_key_rejected`, `test_notification_to_other_tenant_user_fails` |
| Alta | Aprovação sem escopo de departamento; ação executada como aprovador | escopo de visibilidade na aprovação/cancelamento; ação roda como solicitante com permissão e allow-list rechecadas | `test_approval_scoped_to_visible_tasks` |
| Alta | Envenenamento de memória por colisão de título | só autor/admin publica nova versão; ACL original preservada; dedup só entre documentos visíveis | `test_memory_title_collision_cannot_overwrite_others_document` |
| Média | Sintaxe de busca abortava a transação e perdia auditoria | só `websearch_to_tsquery`; savepoint em volta de cada ferramenta | `test_bad_search_syntax_is_harmless` |
| Média | Health check com credenciais exigia só leitura | exige `integrations.manage` | `test_integration_health_requires_manage` |
| Baixa | Login: timing, lock expirado, chave de rate limit, token no corpo | bcrypt sempre; reset ao expirar; chaves normalizadas; token só com `X-MUSE-Client: api` | `test_cookie_session_and_logout_revokes` |
| Baixa | Segredo JWT padrão fora de produção; redação por nome exato; `logo_url` `//` | recusa fora de dev/test; redação por substring; bloqueio de `//` | `test_redaction_substring_and_logo_url` |

## Revisão de segurança #2 (2026-12-18, Fase 3) — corrigida
| Sev. | Achado | Correção | Teste |
|---|---|---|---|
| Alta | Chamada aprovada podia ser reexecutada após queda do worker/retry (envio duplicado) | chamada `in_flight` não idempotente nunca é repetida (resultado "desconhecido"); ação de impacto interrompida → `failed` sem replay (reaper 008); retry limpa aprovações e volta a `waiting_approval` | `test_interrupted_external_call_is_not_replayed`, `test_retry_of_failed_impact_action_requires_new_approval` |
| Alta | DSN do conector PostgreSQL contornava a guarda SSRF (socket local, rede interna, próprio banco do MUSE) | `_check_dsn`: só host TCP público; proíbe hostaddr/service/passfile/options/ssl* | `test_pg_dsn_ssrf_guard` |
| Média | Aprovação ligada só ao nome da ferramenta (nível/integração podiam mudar depois) | aprovação vinculada a `key` (integração+capacidade) e nível; mudança → nova aprovação; colisão de nomes não sobrescreve | `test_approval_invalidated_when_tool_level_rises` |
| Média | Chamada lenta podia expirar o lock e duas réplicas executarem a mesma tarefa | timeout no provedor Anthropic (240 s < lock 300 s); estado só é gravado por quem detém o lock; perda de lock encerra a execução | — |
| Média | Cancelar durante uma ação revertia a auditoria do efeito já realizado | auditoria gravada antes da transição; passos executados de tarefas-objetivo auditados | — |
| Baixa | `..` em parâmetros de caminho REST; faixa 100.64/10; `reap(0)`; catálogo MCP habilitado na criação/troca de URL; to-dos do agente consumidos pelo worker | rejeitados; bloqueada; mínimo de 60 s; catálogo só via sync e desabilitado ao trocar URL; tipo `manual` não é reivindicado | `test_rest_path_dot_segments_rejected`, `test_agent_created_todo_is_not_executed_by_worker` |

Pendências conhecidas (Fase 7): DNS rebinding entre a checagem e a conexão HTTP (fixar IP resolvido no
transporte); limite de bytes/tempo total em respostas REST/MCP; filtro de `set_config`/`dblink` nas
consultas SQL configuradas pelo admin (risco baixo: só administradores as escrevem).
