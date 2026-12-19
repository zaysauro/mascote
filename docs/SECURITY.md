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

## Pendências
Resolvidas na Fase 7: rotação de chaves, MFA de operadores, CSP no web, rate limit distribuído, backups
cifrados testados, DNS rebinding, teto de respostas, filtro de funções SQL, papel de banco do console,
reverificação de domínios, tokens de convite fora de URLs.
Em aberto: MFA para usuários das empresas; política de retenção automatizada (exclui dados — exige decisão
do negócio); CSP com nonce (hoje `script-src 'unsafe-inline'`, exigido pelo Next.js); teto de bytes por
linha no conector SQL (hoje limitado por linhas e tempo); varredura de dependências no CI; pentest externo;
validação dos contêineres em um host com Docker.

## Revisão de segurança #1 (2026-12-18) — corrigida
| Sev. | Achado | Correção | Teste |
|---|---|---|---|
| Alta | FKs ignoram RLS → referência a IDs de outro tenant | migration 005: FKs compostas `(tenant_id, col)`; validação de destinatário | `test_cross_tenant_foreign_key_rejected`, `test_notification_to_other_tenant_user_fails` |
| Alta | Aprovação sem escopo de departamento; ação executada como aprovador | escopo de visibilidade na aprovação/cancelamento; ação roda como solicitante com permissão e allow-list rechecadas | `test_approval_scoped_to_visible_tasks` |
| Alta | Envenenamento de memória por colisão de título | só autor/admin publica nova versão; ACL original preservada; dedup só entre documentos visíveis | `test_memory_title_collision_cannot_overwrite_others_document` |
| Média | Sintaxe de busca abortava a transação e perdia auditoria | só `websearch_to_tsquery`; savepoint em volta de cada ferramenta | `test_bad_search_syntax_is_harmless` |
| Média | Health check com credenciais exigia só leitura | exige `integrations.manage` | `test_integration_health_requires_manage` |
| Baixa | Login: timing, lock expirado, chave de rate limit, token no corpo | bcrypt sempre; reset ao expirar; chaves normalizadas; token só com `X-Mascote-Client: api` | `test_cookie_session_and_logout_revokes` |
| Baixa | Segredo JWT padrão fora de produção; redação por nome exato; `logo_url` `//` | recusa fora de dev/test; redação por substring; bloqueio de `//` | `test_redaction_substring_and_logo_url` |

## Revisão de segurança #2 (2026-12-18, Fase 3) — corrigida
| Sev. | Achado | Correção | Teste |
|---|---|---|---|
| Alta | Chamada aprovada podia ser reexecutada após queda do worker/retry (envio duplicado) | chamada `in_flight` não idempotente nunca é repetida (resultado "desconhecido"); ação de impacto interrompida → `failed` sem replay (reaper 008); retry limpa aprovações e volta a `waiting_approval` | `test_interrupted_external_call_is_not_replayed`, `test_retry_of_failed_impact_action_requires_new_approval` |
| Alta | DSN do conector PostgreSQL contornava a guarda SSRF (socket local, rede interna, próprio banco do Mascote) | `_check_dsn`: só host TCP público; proíbe hostaddr/service/passfile/options/ssl* | `test_pg_dsn_ssrf_guard` |
| Média | Aprovação ligada só ao nome da ferramenta (nível/integração podiam mudar depois) | aprovação vinculada a `key` (integração+capacidade) e nível; mudança → nova aprovação; colisão de nomes não sobrescreve | `test_approval_invalidated_when_tool_level_rises` |
| Média | Chamada lenta podia expirar o lock e duas réplicas executarem a mesma tarefa | timeout no provedor Anthropic (240 s < lock 300 s); estado só é gravado por quem detém o lock; perda de lock encerra a execução | — |
| Média | Cancelar durante uma ação revertia a auditoria do efeito já realizado | auditoria gravada antes da transição; passos executados de tarefas-objetivo auditados | — |
| Baixa | `..` em parâmetros de caminho REST; faixa 100.64/10; `reap(0)`; catálogo MCP habilitado na criação/troca de URL; to-dos do agente consumidos pelo worker | rejeitados; bloqueada; mínimo de 60 s; catálogo só via sync e desabilitado ao trocar URL; tipo `manual` não é reivindicado | `test_rest_path_dot_segments_rejected`, `test_agent_created_todo_is_not_executed_by_worker` |

Pendências conhecidas (Fase 7): DNS rebinding entre a checagem e a conexão HTTP (fixar IP resolvido no
transporte); limite de bytes/tempo total em respostas REST/MCP; filtro de `set_config`/`dblink` nas
consultas SQL configuradas pelo admin (risco baixo: só administradores as escrevem).

## Revisão de segurança #3 (2026-12-18, Fase 4) — corrigida
| Sev. | Achado | Correção | Teste |
|---|---|---|---|
| Alta | Automação por evento via dados de tarefas de outros departamentos (payload em notificação/objetivo) | escopo por departamento no despacho **e** na execução (`event_visible`); integração/notificação exigem `integrations.read`/`audit.read` | `test_event_automation_respects_department_scope` |
| Média | Gestor aprovava a própria automação com envio externo; aprovação de versão desatualizada | aprovação por outra pessoa + `updated_at` revisado obrigatório (409 se mudou) | `test_external_channel_requires_approval_and_edit_resets_it` |
| Média | Erro não-`ConnectorError` no envio WhatsApp → reenvio a cada 10 min sem contar tentativas | tentativa marcada "em envio" e contada antes da chamada (transação própria); qualquer exceção conta; envio interrompido nunca é reenviado | `test_delivery_provider_crash_is_bounded_and_never_resent` |
| Média | Webhook: corpo lido inteiro, limite por automação gasto sem autenticação, amplificação de custo | leitura em streaming com teto de 64 KB; parse só após o token; limite por automação só para chamadas autenticadas; teto diário (100 tarefas / 500 notificações) | `test_webhook_rejects_nested_json_and_spoofed_delimiters` |
| Baixa-média | JSON profundamente aninhado causava 500 sem autenticação | `RecursionError` tratado; parse após autenticação | idem |
| Baixa | Delimitador `<trigger_data>` falsificável pelo payload | `<`/`>` escapados como `\u003c`/`\u003e` | idem |
| Baixa | Tarefas/notificações filhas de uma execução não herdavam `automation_id` (laço possível) | propagado pelo Task Engine às ferramentas | — |
| Baixa | Descoberta de trabalho entre tenants com `LIMIT` sem ordem; chaves do rate limiter nunca podadas | ordem aleatória (010); poda periódica | — |

Notas: atrás de proxy, rode o uvicorn com `--proxy-headers --forwarded-allow-ips=<proxy>` para o rate limit
por IP. Variáveis `{{payload.*}}` em notificações externas inserem conteúdo de terceiros num template
aprovado — use-as com parcimônia em canais externos.

## Revisão de segurança #4 (2026-12-18, Fase 5 — BI) — corrigida
| Sev. | Achado | Correção | Teste |
|---|---|---|---|
| Alta | BI ignorava o escopo de departamento de `metrics` (discover/criar indicador expunham números de outros departamentos) | `read_capability` aplica o mesmo escopo da ferramenta do assistente: sem `metrics.read_all`, `department` é forçado ao próprio (divergência → 403) | `test_bi_respects_metrics_department_scope` |
| Média | `reports.manage` sozinho consultava integrações | `integrations.query` exigido dentro de `read_capability` (vale para BI e condições de automação) | `test_reports_manage_alone_cannot_query_integrations` |
| Média | Nome do relatório fora do bloco escapado permitia injetar números na análise por IA | nome e linhas vão juntos no JSON escapado dentro de `<report_data>` | `test_report_name_cannot_inject_numbers_into_analysis` |
| Média | Mudar caminho/parâmetros/unidade mantinha o valor antigo como atual e misturava históricos | `definition_version` (012): nova definição = novo histórico + leitura imediata | `test_changing_definition_starts_new_history` |
| Baixa | Quebras de linha em células injetavam linhas no Markdown | células normalizadas para uma linha | `test_markdown_cells_cannot_inject_lines` |
| Baixa | Sem limites em descoberta, atualização e geração | rate limit por usuário (20/10 por min), 300 indicadores por empresa, 50 relatórios manuais/dia por usuário | — |
| Baixa | Relatório mostrava nomes de indicadores fora do escopo; acesso via link sem prazo; cron inválido parava em silêncio | nome oculto "(indicador restrito)"; link vale 30 dias; erro registrado no indicador | — |

## Revisão de segurança #5 (Fase 6 — white label, console da plataforma, convites, domínios)
Revisão independente do backend da Fase 6. Corrigidos, com testes de regressão em `tests/test_white_label.py`:
- **ALTA — tomada de conta por reconvite**: `POST /users/{id}/invite` não verificava se o alvo tinha permissões
  que o solicitante não possui; um perfil com `users.manage` podia gerar o convite de um proprietário pendente e
  ativá-lo com a própria senha. Agora reconvite e edição usam a mesma guarda (`_guard_target`).
- **MÉDIA — proprietário pendente contava como proprietário ativo**: a guarda de "pelo menos um proprietário"
  ignorava `activated_at`; isso permitia ficar sem proprietário utilizável e reabria o convite do operador.
  Agora só contam proprietários ativados, e o operador só gera convite de proprietário para empresas em que
  ninguém jamais ativou acesso — o console nunca consegue entrar em uma empresa em uso.
- **BAIXA** — cliente DNS: cabeçalho/registros truncados viravam erro 500; agora são `DNSError`, com checagem de
  limites e da origem da resposta. Verificação simultânea do mesmo domínio por duas empresas tratava a violação
  de unicidade como 500; agora retorna "já verificado por outra empresa". Assistentes especialistas passam a
  respeitar o departamento. `/api/public/branding` tem limite por IP.

Pendências registradas para a Fase 7:
- Domínios verificados não expiram: reverificar o TXT periodicamente no worker e desverificar após falhas
  repetidas; permitir que o operador libere um domínio.
- As funções definer da plataforma confiam em qualquer código que rode como `mascote_app` (defesa em
  profundidade: hoje só a API usa essa role e o conector SQL não alcança o banco do Mascote). Mover as rotas da
  plataforma para uma role de banco própria (`mascote_platform`).
- Tokens de convite aparecem no caminho da URL (logs de acesso do proxy): configurar o proxy para não registrar
  `/api/public/invites/*`, ou mover o token para o corpo.

## Revisão de segurança #6 (Fase 7 — hardening)
Revisão independente do hardening. Corrigidos, com testes em `tests/test_hardening.py`:
- **MÉDIA — teto de resposta contornável por compressão**: o limite contava bytes comprimidos e o httpx
  descomprimia depois (51 KB de gzip → 50 MB). O transporte agora pede `Accept-Encoding: identity` e recusa
  qualquer `Content-Encoding`.
- **MÉDIA — limite de login compartilhado por todos no compose**: a API via todos os clientes com o IP do
  contêiner web. Agora a rede do compose tem sub-rede fixa e só ela é confiável para `X-Forwarded-For`;
  o proxy TLS deve sobrescrever o cabeçalho (documentado em OPERATIONS.md).
- **BAIXA** — filtro de funções SQL contornável com `E'..'`/`U&".."`/barras invertidas: essa sintaxe é recusada;
  rótulos de métricas ilimitados via métodos HTTP arbitrários: métodos desconhecidos viram `OTHER`; senha do
  banco visível em `ps` nos scripts de backup: vai por `PGPASSWORD`; backup sem autenticação: arquivo `.hmac`
  (HMAC-SHA256 derivado da frase-senha) verificado antes de restaurar (testado com arquivo adulterado);
  segredos JWT anteriores não validados em produção: mesmas regras do segredo atual; limitador no Postgres
  podendo esperar pelo próprio pool: usa um pool separado; `/api/ready` não lista nomes de migrations;
  faixa IPv6 `fec0::/10` bloqueada.
Verificado sem achados: IP fixado (IPv6, IPv4 mapeado, NAT64, proxies de ambiente ignorados, TLS pelo nome),
TOTP (comparação em tempo constante, reuso bloqueado, falha de decifragem nega), JWT (algoritmo fixo),
isolamento do papel `mascote_platform` (conferido em `pg_proc`), as 30 montagens de SQL por f-string
(só identificadores definidos no servidor), retenção de backups e portas do compose.
