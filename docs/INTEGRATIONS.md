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
| Google Workspace | Calendar/Drive/Sheets | ⏳ Fase 3 (OAuth por tenant) | — |
| REST/Webhook/PostgreSQL (CRM) | consultas configuráveis | ⏳ Fase 3 | — |
| MCP | catálogo de ferramentas, permissões, log | ⏳ Fase 3 | — |

Erros: `ConnectorError` → retornado ao modelo como erro de ferramenta e registrado em `tool_calls`.
Rate limit do provedor (HTTP 429) é tratado como erro explícito. Health check:
`POST /api/integrations/{id}/health`.

Nenhuma credencial real está no repositório. Ativar Monday/WhatsApp reais exige autorização do
responsável e o segredo gravado cifrado (endpoint de gestão de credenciais: Fase 3).
