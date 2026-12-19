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
