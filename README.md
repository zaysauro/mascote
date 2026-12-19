# Mascote — Corporate AI Employee

Plataforma white label de agentes corporativos: assistente executivo, assistentes de gestores,
memória organizacional, motor de tarefas com aprovações, conectores e auditoria — multi-tenant
com isolamento no PostgreSQL (Row Level Security).

## Rodar localmente (sem Docker)
Requisitos: Python 3.12+ com [uv](https://docs.astral.sh/uv/), Node 20+, PostgreSQL 15+ com pgvector.

```bash
cd backend
uv sync
uv run python -m scripts.bootstrap_db      # cria banco `mascote`, role `mascote_app` e aplica migrations
uv run python -m scripts.seed_demo          # tenants FICTÍCIOS: aurora, vertice
uv run uvicorn app.main:app --port 8000
```
```bash
cd web && npm install && npm run dev        # http://localhost:3000
```
Login de demonstração: empresa `aurora`, `owner@aurora.test` / `mascote-demo-2026`
(outros: `comercial@`, `financeiro@`, `colab@aurora.test`; `owner@vertice.test`).

Console da plataforma (`/plataforma`): crie um operador — a senha é pedida no terminal, nunca fica no código:
`uv run python -m scripts.create_operator ops@exemplo.test "Operador" --totp` (`--totp` mostra uma única vez o
endereço `otpauth://` para o aplicativo autenticador; obrigatório fora de desenvolvimento e requer
`MASCOTE_CREDENTIALS_KEY`). Implantação, backup e rotação de chaves: [`docs/OPERATIONS.md`](docs/OPERATIONS.md).

## Rodar com Docker
```bash
cp .env.example .env   # ajuste segredos
docker compose up --build
docker compose exec api python -m scripts.seed_demo
```

## Provedor de IA
Padrão `mock` (offline, determinístico, só repete dados das ferramentas). Para usar Claude:
`MASCOTE_DEFAULT_PROVIDER=anthropic` e credenciais via `ant auth login` (ou `ANTHROPIC_API_KEY`).
Para modelos locais: `MASCOTE_DEFAULT_PROVIDER=ollama`, `MASCOTE_OLLAMA_MODEL=<modelo com tool calling>`.
Também configurável por tenant (`tenants.ai_config`) e por agente.

## Testes
`cd backend && uv run pytest -q`

Documentação: [docs/](docs/) · Guia para agentes: [CLAUDE.md](CLAUDE.md)

## Apps de desktop (Mac e Windows)
O Mascote também tem aplicativo nativo para Mac e Windows em [`desktop/`](desktop/README.md). Os
instaladores são gerados pelo GitHub Actions (workflow **Apps de desktop**).
