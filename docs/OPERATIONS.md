# Operações do Mascote

Guia para quem instala e opera o Mascote. Legenda de validação:

- **[validado localmente]** — executado nesta máquina (macOS, PostgreSQL 17 Homebrew) em 2026-12-18.
- **[não validado]** — escrito e revisado, mas não executado: o Docker não está instalado na máquina de
  desenvolvimento, então nenhuma imagem foi construída e o `docker-compose.yml` nunca subiu.

| Item | Estado |
|---|---|
| `scripts/backup.sh` / `scripts/restore.sh` (backup, restauração, contagem de linhas, recusas de segurança, retenção, checksum adulterado) | validado localmente |
| Build Next.js `output: "standalone"` + execução de `server.js` com o layout da imagem (login 200, estáticos 200, rewrite `/api` → `http://api:8000`) | validado localmente (fora do Docker, em cópia temporária) |
| `uv sync --frozen --no-dev` (lockfile coerente, sem pytest/ruff) | validado localmente |
| `docker-compose.yml` (YAML, âncoras, healthchecks Python compilam) | validado estaticamente |
| Build das imagens, healthchecks em execução, `read_only`, `cap_drop`, serviço `backup` | **não validado** |

## 1. Checklist de implantação

1. **Segredos** — copie `.env.example` para `.env` (`chmod 600 .env`) e gere cada valor:
   ```sh
   openssl rand -base64 32 | tr -d '/+='   # POSTGRES_PASSWORD, MASCOTE_APP_DB_PASSWORD, MASCOTE_PLATFORM_DB_PASSWORD
   openssl rand -base64 48                 # MASCOTE_JWT_SECRET (>= 32 caracteres)
   cd backend && uv run python -m scripts.gen_key   # MASCOTE_CREDENTIALS_KEY (Fernet)
   openssl rand -hex 32                    # MASCOTE_METRICS_TOKEN
   openssl rand -base64 32                 # MASCOTE_BACKUP_PASSPHRASE (guarde também num cofre, fora do servidor)
   ```
   Senhas de banco sem `/ + = @ :` (vão dentro de URLs). Nunca commite o `.env`.
2. **TLS / proxy reverso** — coloque Caddy, nginx ou um balanceador com HTTPS na frente do serviço `web`
   (porta 3000, publicada só em `127.0.0.1`). O navegador fala só com o `web`; ele repassa `/api/*` para
   a API pela rede interna. A API também fica em `127.0.0.1:8000` (para diagnóstico/métricas); não a exponha
   na internet. A API confia em `X-Forwarded-For` só vindo da rede do compose (`MASCOTE_FORWARDED_ALLOW_IPS`,
   padrão `172.28.0.0/24`); o proxy TLS deve **sobrescrever** esse cabeçalho com o IP real do cliente (nunca
   anexar), senão um cliente forjaria o IP usado nos limites de login.
3. **`MASCOTE_COOKIE_SECURE=true`** (padrão do compose). Só use `false` em desenvolvimento sem HTTPS.
4. **Banco nunca publicado** — o serviço `db` não tem `ports:`. Não adicione. Dados no volume `pgdata`.
5. **`MASCOTE_RATE_LIMIT_BACKEND=postgres`** se houver (ou puder haver) mais de uma réplica da API.
6. **Backup agendado e senha do backup guardada fora do servidor** (seção 5) antes de receber dados reais.
7. Revise `docs/SECURITY.md`.

Endurecimento já aplicado no compose [não validado]: `restart: unless-stopped`, `no-new-privileges`,
`cap_drop: ALL` (api/worker/web/backup), sistema de arquivos `read_only` + `tmpfs /tmp` (api/worker/backup),
limites de CPU/memória, rotação de logs (`json-file`, 5×20 MB), usuários não-root (uid 10001 no backend,
`node` no web), imagens base fixadas por versão menor.

## 1b. Implantação serverless (Vercel + Postgres gerenciado)

`vercel.json` publica site e API no mesmo domínio. Diferenças em relação ao servidor tradicional:

- `MASCOTE_SERVERLESS=true`: não existe processo de worker permanente. Um ciclo curto (até
  `MASCOTE_WORKER_CYCLE_SECONDS`, padrão 45) roda depois de cada escrita bem-sucedida e no cron diário de
  `/api/internal/worker`, protegido por `CRON_SECRET`. **Agendamentos com hora marcada podem atrasar até a próxima
  escrita ou o próximo cron**; para pontualidade, use um cron mais frequente ou um worker dedicado.
- `MASCOTE_CLIENT_IP_HEADER=x-real-ip`: só configure um cabeçalho que o proxy à frente sobrescreva.
- `MASCOTE_DB_PREPARED_STATEMENTS=false` com pooler em modo transação.
- `scripts.bootstrap_db` roda de fora, com a conexão do dono. O runtime recebe apenas `mascote_app` e
  `mascote_platform`; a credencial do dono nunca vai para o ambiente de produção.
- Rollback: promova o deploy anterior na Vercel. Isso não desfaz migrations (algumas trocam
  funções e restrições): antes de aplicar uma nova, faça backup (seção 5).

## 2. Primeira execução

```sh
docker compose build
docker compose up -d                       # db -> api (bootstrap + migrations) -> worker, web
docker compose ps                          # todos "healthy"
docker compose exec api python -m scripts.create_operator ops@sua-empresa.com "Nome do operador"
```
A API roda `python -m scripts.bootstrap_db` a cada start (idempotente: cria/atualiza os papéis
`mascote_app` e `mascote_platform`, cria o banco `mascote`, aplica migrations pendentes). O operador entra em
`/plataforma` e cria as empresas pelo assistente de onboarding.

Sem Docker (desenvolvimento): `cd backend && uv run python -m scripts.bootstrap_db` e
`uv run python -m scripts.create_operator <email> "<nome>"` (senha lida interativamente ou de
`MASCOTE_OPERATOR_PASSWORD`).

## 3. Saúde, prontidão e métricas

| Endpoint | Uso | Resposta |
|---|---|---|
| `GET /api/health` | liveness (processo vivo) | 200 `{status, db, version}` |
| `GET /api/ready` | readiness: banco acessível **e** todas as migrations aplicadas | 200 pronto / 503 não pronto |
| `GET /api/metrics` | Prometheus (texto) | exige `Authorization: Bearer $MASCOTE_METRICS_TOKEN` |

Healthchecks do compose: `api` → `/api/ready`; `worker` → o arquivo `MASCOTE_WORKER_HEARTBEAT_FILE`
(`/tmp/mascote-worker-heartbeat`) precisa ter sido tocado nos últimos 60 s (o worker o toca a cada volta do
loop); `web` → `GET /login` < 500; `db` → `pg_isready`. `worker` e `web` só sobem com a `api` saudável.
Uma tarefa longa (> 60 s) pode deixar o worker "unhealthy" temporariamente; o compose não reinicia por isso.

Coleta de métricas pelo host:
```sh
curl -s -H "Authorization: Bearer $MASCOTE_METRICS_TOKEN" http://127.0.0.1:8000/api/metrics
```

## 4. Logs

- A API emite **uma linha JSON por requisição**, com `request_id` (também devolvido no cabeçalho da
  resposta). Para investigar um erro relatado por um usuário, peça o request id e filtre:
  `docker compose logs api | grep '"request_id": *"<id>"'`.
- Worker: `docker compose logs -f worker` (tarefas, automações, ciclos de BI, erros do loop).
- Os logs não devem conter segredos nem conteúdo de credenciais; auditoria de negócio fica no banco
  (`audit_log`, `platform_audit`), não nos logs.
- Rotação: driver `json-file`, 20 MB × 5 arquivos por container. Para retenção longa, envie para um
  coletor (Loki, CloudWatch etc.).

## 5. Backup e restauração

### Como funciona
`backend/scripts/backup.sh`: `pg_dump --format=custom` do banco em `MASCOTE_ADMIN_DATABASE_URL` →
`openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt` (senha via `-pass env:MASCOTE_BACKUP_PASSPHRASE`, nunca na
linha de comando) → `mascote-YYYYmmddTHHMMSSZ.dump.enc` + `.sha256` em `MASCOTE_BACKUP_DIR` (padrão `./backups`).
Recusa rodar sem senha ou com senha < 16 caracteres. Retenção `MASCOTE_BACKUP_KEEP` (padrão 14; 0 = manter
tudo) apaga **apenas arquivos** `mascote-*.dump.enc` antigos (e o `.sha256` correspondente) daquele diretório.
A URL do banco aparece na lista de processos durante o `pg_dump`; rode o backup num container/host dedicado.

`backend/scripts/restore.sh [--force] <arquivo.dump.enc> <banco_destino>`: confere o sha256, cria o banco de
destino se não existir, decifra em streaming e roda `pg_restore --no-owner --exit-on-error
--single-transaction` (tudo ou nada). O nome do banco de destino é **obrigatório** (não há padrão).
Recusa restaurar sobre um banco com tabelas, a menos que `--force` seja passado (aí usa `--clean --if-exists`).

**Papéis**: `mascote_app` e `mascote_platform` são do cluster, não do dump. Num cluster novo rode antes
`python -m scripts.bootstrap_db` (cria os papéis). O restore mantém os GRANTs e as políticas RLS do dump
(por isso os papéis precisam existir) e a tabela `schema_migrations`; depois rode
`python -m scripts.migrate <url-admin-do-banco>` para aplicar apenas migrations mais novas que o backup.

### Agenda recomendada
- Diário (ex.: 03:00 UTC), retenção 14; copie o diretório para armazenamento externo (outro host/bucket com
  versionamento). Exemplo de cron no host:
  ```cron
  0 3 * * * cd /opt/mascote && docker compose --profile ops run --rm backup >> /var/log/mascote-backup.log 2>&1
  ```
  O diretório do host (`MASCOTE_BACKUP_HOST_DIR`, padrão `./backups`) deve ser gravável pelo uid 10001:
  `mkdir -p backups && sudo chown 10001:10001 backups && chmod 700 backups`. Não commite `backups/`.
- **Simulado de restauração mensal** (abaixo). Backup que nunca foi restaurado não conta.

### Simulado de restauração — comandos testados [validado localmente]
Executado em 2026-12-18 contra o banco de desenvolvimento local (`mascote` apenas lido; destino `mascote_restore_check`
criado e depois removido):
```sh
cd backend
export MASCOTE_BACKUP_PASSPHRASE="$(openssl rand -base64 32)"   # no simulado; em produção, a senha real do cofre
MASCOTE_ADMIN_DATABASE_URL=postgresql:///mascote MASCOTE_BACKUP_DIR=/caminho/backups ./scripts/backup.sh
#   backup: wrote .../mascote-20261219T013930Z.dump.enc (176768 bytes)
MASCOTE_ADMIN_SERVER_URL=postgresql:///postgres \
  ./scripts/restore.sh /caminho/backups/mascote-20261219T013930Z.dump.enc mascote_restore_check
# comparar contagens (todas as tabelas de usuário deram iguais: tenants 3, users 7, audit_log 24, tasks 2,
# indicators 1, sessions 2, schema_migrations 13, ...; 27 políticas RLS; extensões vector/pgcrypto/pg_trgm)
for t in tenants users audit_log tasks indicators; do
  echo "$t $(psql postgresql:///mascote -Atc "select count(*) from $t") $(psql postgresql:///mascote_restore_check -Atc "select count(*) from $t")"
done
psql postgresql:///postgres -c "DROP DATABASE mascote_restore_check"
```
Também verificado: senha curta → recusa; sem banco de destino → uso; destino não vazio sem `--force` →
recusa; senha errada → falha sem alterar o destino (transação única); arquivo adulterado → "sha256 mismatch";
retenção remove só arquivos `mascote-*.dump.enc` antigos e ignora outros arquivos.

### Mesmo simulado com Docker [não validado]
```sh
docker compose --profile ops run --rm backup
docker compose --profile ops run --rm backup /app/scripts/restore.sh /backups/mascote-<stamp>.dump.enc mascote_restore_check
docker compose exec db psql -U postgres -d mascote_restore_check -Atc "select count(*) from tenants"
docker compose exec db psql -U postgres -c "DROP DATABASE mascote_restore_check"
```

### Desastre (servidor perdido)
Restaure sempre num banco **vazio/inexistente** e só depois rode as migrations. `--force` sobre um banco já
migrado só é seguro se ele estiver exatamente na mesma versão de schema do backup: o `--clean` não remove
objetos que só existem no destino, e a migration seguinte falha (verificado localmente: restaurar um backup
com 13 migrations sobre um banco com 14 fez a 014 falhar com `DuplicateFunction`).
1. Host novo, mesmo `.env`: `docker compose up -d db`.
2. Crie só os papéis, sem tocar no banco `mascote`: `docker compose run --rm --no-deps api python -m
   scripts.bootstrap_db --db mascote_roles_tmp`, depois
   `docker compose exec db psql -U postgres -c "DROP DATABASE mascote_roles_tmp"` (banco auxiliar vazio).
3. `docker compose --profile ops run --rm backup /app/scripts/restore.sh /backups/<arquivo> mascote`
   (o banco `mascote` não existe ainda, então é criado e restaurado).
4. `docker compose up -d` — o bootstrap da API aplica só as migrations mais novas que o backup
   (verificado localmente: restore em banco novo + `scripts.migrate` aplicou apenas a 014).
5. Use o **mesmo** `MASCOTE_CREDENTIALS_KEY` (senão as credenciais de integrações ficam ilegíveis) e o mesmo
   `MASCOTE_JWT_SECRET` (ou todos fazem login de novo).

## 6. Rotação de chaves

### JWT (`MASCOTE_JWT_SECRET`)
1. Mova o segredo atual para `MASCOTE_JWT_PREVIOUS_SECRETS` (lista separada por vírgula).
2. Gere o novo (`openssl rand -base64 48`) em `MASCOTE_JWT_SECRET`.
3. `docker compose up -d api worker` (reinício). Novos tokens são assinados com o novo; os antigos seguem
   válidos até expirar.
4. Após o tempo de vida da sessão (**12 h**, `MASCOTE_SESSION_HOURS`), esvazie `MASCOTE_JWT_PREVIOUS_SECRETS` e
   reinicie de novo. Em caso de vazamento, pule a etapa 1 (todos precisam entrar de novo).

### Credenciais de integrações (`MASCOTE_CREDENTIALS_KEY`, Fernet)
1. Gere uma chave (`uv run python -m scripts.gen_key`) e coloque-a **na frente**:
   `MASCOTE_CREDENTIALS_KEY=<nova>,<antiga>` (a primeira cifra, todas decifram). Reinicie api e worker.
2. Recifre tudo com a nova chave: `docker compose exec api python -m scripts.rotate_credentials`
   (sem Docker: `cd backend && uv run python -m scripts.rotate_credentials`).
3. Remova a chave antiga (`MASCOTE_CREDENTIALS_KEY=<nova>`) e reinicie. Faça um backup novo.

### Outros
- Senhas de banco: `ALTER ROLE ... PASSWORD` (o `bootstrap_db` faz isso para `mascote_app`/`mascote_platform` a
  partir do `.env` no próximo start da API), depois reinicie.
- `MASCOTE_METRICS_TOKEN`: troque no `.env` e no coletor, reinicie a API.
- `MASCOTE_BACKUP_PASSPHRASE`: vale para backups novos; mantenha a antiga no cofre enquanto existirem backups
  cifrados com ela.

## 7. Escala

- **Worker**: seguro escalar (`docker compose up -d --scale worker=3`): fila com `SKIP LOCKED`, heartbeat e
  reaper de tarefas de workers mortos.
- **API**: várias réplicas exigem `MASCOTE_RATE_LIMIT_BACKEND=postgres` (limitador compartilhado). Com
  `memory`, cada réplica conta separadamente e o limite efetivo multiplica. Com réplicas, remova o
  `ports:` da API e balanceie pelo proxy.
- O banco é o ponto central: monitore conexões (`max_connections`) ao somar réplicas.

## 8. Incidentes — primeiros passos

1. **Empresa (tenant) comprometida ou abusiva**: console da plataforma `/plataforma` → empresa → **Suspender**
   (com motivo). Bloqueia login e sessões da API daquele tenant e pausa o trabalho em segundo plano; nada é
   apagado. Reativar pelo mesmo console. (API: `POST /api/platform/tenants/{id}/suspend`.)
2. **Usuário comprometido**: o administrador da empresa desativa o usuário (`PATCH /api/users/{id}`
   `{is_active:false}`) — encerra as sessões dele.
3. **Revogar todas as sessões** (vazamento do segredo JWT ou do banco): troque `MASCOTE_JWT_SECRET` sem preencher
   `MASCOTE_JWT_PREVIOUS_SECRETS` e reinicie. Alternativa pontual, como admin no banco:
   `UPDATE sessions SET revoked_at = now() WHERE revoked_at IS NULL;` (e `platform_sessions` para operadores).
4. **Chave de credenciais vazada**: rotacione (seção 6) e troque as credenciais nos sistemas de origem.
5. Preserve evidências: `audit_log`, `platform_audit` e logs da API (por `request_id`) antes de qualquer
   limpeza; faça um backup imediato.
