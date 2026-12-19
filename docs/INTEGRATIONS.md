# Integration Gateway

Contrato (`connectors/base.py`): cada conector declara `capabilities = {nome: nível_de_autonomia}`,
implementa `health()` e `cap_<nome>()`, e devolve `ConnectorResult(data, source, fetched_at, period,
is_fictitious)`. Uma instância é criada por linha de `integrations` do tenant (config própria + segredo
cifrado), então credenciais nunca cruzam tenants.

| Tipo (`kind`) | Capacidades | Estado | Configuração |
|---|---|---|---|
| `demo_business` | metrics (1) | ✅ dados **fictícios** rotulados | `config.dataset` |
| `monday` | list_boards (1), board_items (1), update_item_status (3) | ✅ estrutura + testes com mock | segredo = API token; `config.allowed_boards` opcional |
| `whatsapp_evolution` | send_text (3) | ✅ estrutura, `dry_run=true` por padrão | `config.base_url`, `config.instance`, segredo = apikey |
| `google_workspace` | calendar_events, drive_search, sheets_read (1) | ✅ testes com mock | segredo = JSON OAuth (client_id/secret/refresh_token); allow-lists de agendas/planilhas |
| `rest_api` | uma por endpoint configurado; não-GET ≥ 3 | ✅ testes com mock | `base_url` https, `endpoints`, `health_path`; segredo = token |
| `postgres_sql` | uma por consulta nomeada (1) | ✅ testado contra Postgres local | só SELECT/WITH, revalidado a cada chamada, transação READ ONLY + statement_timeout; segredo = DSN |
| `mcp` | uma por ferramenta do catálogo **habilitada** | ✅ testes com mock | `url`; `sync-tools` importa novas ferramentas desabilitadas em nível 3; admin habilita/ajusta nível |

Erros: `ConnectorError` → retornado ao modelo como erro de ferramenta e registrado em `tool_calls`.
Rate limit do provedor (HTTP 429) é tratado como erro explícito. Health check:
`POST /api/integrations/{id}/health`.

## Ferramentas de conector para agentes (Fase 3)
Cada capacidade vira a ferramenta `int_<integração>__<capacidade>` quando: o agente tem `connector:*`
(ou o nome exato) na allow-list, o usuário tem `integrations.query`, a integração está habilitada e,
se `config.allowed_departments` existir, o departamento do usuário está nela. O nível de autonomia da
capacidade vale como o de qualquer ferramenta (≥3 → aprovação humana).

## Credenciais
`PUT /api/integrations/{id}/credentials` (integrations.manage) grava o segredo cifrado (Fernet,
`MASCOTE_CREDENTIALS_KEY`). É **somente escrita**: nenhuma rota devolve o segredo; a auditoria registra
apenas o evento. URLs de conectores passam por guarda SSRF (`connectors/net.py`: https, sem IPs
privados/loopback, sem redirects).

Nenhuma credencial real está no repositório. Ativar qualquer conector real exige autorização do
responsável pelo sistema.
