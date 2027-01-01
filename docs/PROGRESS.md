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

## 2026-12-18 — Incremento 3 (Fase 4: Automation & Notification Engine)
- Automações por agendamento (cron no fuso do tenant), evento (triggers do banco) e webhook com token;
  condições sobre payload ou capacidades de leitura; ações criar tarefa-objetivo ou notificar.
- Execuções idempotentes, como o criador, com intervalo mínimo, retentativas e histórico; prevenção de loops.
- Entrega de notificações: painel, WhatsApp (dry-run → "simulado"), e-mail simulado; horário de silêncio,
  limite por destinatário/hora, retentativas; caixa de entrada com lidas/não lidas e outbox da empresa.
- Migration 009. UI: automações (lista, criação, detalhe, execuções), notificações, política de notificações.
- Validado no navegador: automação criada pela UI, executada pelo worker real, tarefa concluída.

## 2026-12-18 — Incremento 4 (Fase 5: BI)
- Indicadores ligados a capacidades de leitura das integrações, com snapshots append-only, marcação de
  desatualizado/fictício, alertas que geram o evento `indicator.alert`.
- Relatórios (até 30 indicadores) gerados pelo worker, variação vs. 24 h, exportação Markdown/CSV,
  análise opcional por IA restrita aos dados; agendamento pela ação `report` das automações.
- Monitoramento da plataforma (IA, ferramentas, tarefas, automações, notificações, integrações, worker).
- Telas: Relatórios (indicadores + relatórios), detalhe de indicador com gráfico, visualização de execução,
  Monitoramento; Overview com card de indicadores; notificações com link.
- Migration 011; permissões `reports.read`, `reports.manage`, `monitoring.read`.
- Correção: automações por evento ignoram eventos anteriores à sua criação.

## 2026-12-18 — Incremento 5 (Fase 6: White Label e onboarding)
- Console da plataforma (`/plataforma`) com login próprio de operadores: lista de empresas (metadados),
  criação com assistente de onboarding, suspensão/reativação, novo convite do proprietário, auditoria.
- Convites de uso único para proprietário e equipe (`/convite/[token]`); usuários com status
  ativo/convidado/inativo e edição com proteções contra escalonamento.
- Perfis personalizados; cadastro e edição de assistentes; domínios próprios verificados por TXT e login
  pelo domínio; lista "Primeiros passos" na Overview.
- Migration 013; `scripts/create_operator.py`.

## 2026-12-18 — Incremento 6 (Fase 7: Hardening)
- Conectores: IP fixado após a checagem SSRF (HTTP e PostgreSQL), tetos de 10 MB/60 s, filtro de funções SQL.
- Papel `mascote_platform` para o console; MFA TOTP de operadores; rotação de JWT e de chaves de credenciais.
- Limite de requisições no Postgres para várias réplicas; reverificação de domínios; liberação pelo operador.
- `/api/ready`, `/api/metrics`, logs JSON por requisição; CSP no web; índices (migration 014).
- Backup/restauração cifrados (`scripts/backup.sh`, `restore.sh`) testados com restauração real; Docker
  endurecido; `docs/OPERATIONS.md`.

## 2026-12-18 — Incremento 7: Mascote + apps de desktop
- Produto renomeado de MUSE para **Mascote** (código, banco, variáveis `MASCOTE_*`, docs).
- App nativo para Mac e Windows (`desktop/`, Tauri 2), ícone próprio do personagem; testado no Mac
  (configuração do servidor, login, painel, troca de servidor). Windows gerado pelo GitHub Actions.
- CI no GitHub: testes do backend com Postgres/pgvector, build do web, build dos instaladores.

## 2027-01-01 — Incremento 8: produção serverless
- Ciclos curtos do worker (`app/worker/cycle.py`), rota interna de cron, IP do cliente por cabeçalho confiável,
  bootstrap com dono não superusuário (CI testa os dois tipos de dono) e `vercel.json` com site + API.
- Ver `docs/OPERATIONS.md` §1b. Ambiente de avaliação: provedor de IA `mock`, sem tenants de demonstração.

## Próximas tarefas (ordem sugerida)
1. Validar os contêineres em um host com Docker (build, healthchecks, `read_only`).
2. MFA para usuários das empresas; política de retenção (precisa de decisão do negócio, pois exclui dados).
3. OAuth Google pela UI; SMTP real quando autorizado; embeddings e busca híbrida.
