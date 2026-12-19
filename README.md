<p align="center">
  <img src="desktop/src-tauri/icons/128x128@2x.png" width="128" alt="Mascote icon">
</p>

<h1 align="center">Mascote</h1>

<p align="center">
  <b>A corporate AI employee for your company: white-label, multi-tenant, and safe by design.</b><br>
  Executive assistant · manager assistants · organizational memory · tasks with human approval ·
  integrations · automations · business indicators · audit trail<br>
  Web app + native apps for <b>macOS</b> and <b>Windows</b>.
</p>

<p align="center">
  <a href="#-quick-start">Quick start</a> ·
  <a href="#-screenshots">Screenshots</a> ·
  <a href="#-how-it-works">How it works</a> ·
  <a href="#-security-model">Security</a> ·
  <a href="#-desktop-apps-macos--windows">Desktop apps</a> ·
  <a href="#-project-layout">Layout</a>
</p>

<p align="center">
  <img src="docs/screenshots/02-overview.png" alt="Mascote overview dashboard" width="100%">
</p>

> **Status:** MVP complete (phases 1–7: foundation, assistants and memory, integration gateway, task and
> automation engines, BI, white label, hardening). All data in this repository and in the screenshots is
> **fictitious**. The user interface is in Brazilian Portuguese; this README is in English.

---

## ✨ What is Mascote?

Mascote is a platform that gives every company its own **AI employee**. Each company (a *tenant*) gets:

| | |
|---|---|
| 🧑‍💼 **Assistants** | An executive assistant plus specialist assistants per department (sales, finance, operations…), each limited to what its department may see. |
| 🧠 **Organizational memory** | Policies, procedures and documents the assistants consult, with versions, sources and visibility rules. |
| ✅ **Task engine** | Work runs in the background with steps, retries and a full history. Anything with real-world impact waits for a human to approve it. |
| 🔌 **Integration gateway** | Connectors for monday.com, Google Workspace, WhatsApp (Evolution API), any REST API, PostgreSQL databases and MCP servers. |
| ⚙️ **Automations & notifications** | Schedules, events and webhooks that create tasks or send notifications. |
| 📊 **Indicators & reports** | Business metrics collected from the integrations, **always with source and timestamp**, alerts and generated reports. Nothing is invented: an empty source stays empty. |
| 🎨 **White label** | Each company sets the assistant's name, logo, colors, language, time zone and its own domain. |
| 🛡️ **Governance** | Roles and permissions, autonomy levels, immutable audit log, monitoring, and a separate platform console for the operator. |

It is a **generic product**: no company name, table or business rule is hard-coded. Everything company-specific is
configuration.

---

## 📸 Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/01-login.png" alt="Branded login"></td>
    <td width="50%"><img src="docs/screenshots/03-assistant.png" alt="Assistant chat"></td>
  </tr>
  <tr>
    <td><b>Branded login.</b> Typing the company identifier loads that company's assistant name and colors (here the fictitious <i>Aurora Imóveis</i> and its assistant <i>Lia</i>).</td>
    <td><b>Assistant.</b> Answers come from real tool calls, and every figure shows its <b>source, period and query time</b>. Conversations are kept per user.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/04-tasks.png" alt="Tasks"></td>
    <td><img src="docs/screenshots/05-approval.png" alt="Approval"></td>
  </tr>
  <tr>
    <td><b>Tasks.</b> Everything the agents do in the background, with status, autonomy level and the agent responsible.</td>
    <td><b>Human approval.</b> Asking the assistant to message a customer created this task instead of sending anything. Nothing runs until an authorized person approves it.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/08-reports.png" alt="Indicators"></td>
    <td><img src="docs/screenshots/06-integrations.png" alt="Integrations"></td>
  </tr>
  <tr>
    <td><b>Indicators.</b> Each card says where the number came from and when it was updated; stale values are flagged, never shown as current.</td>
    <td><b>Integrations.</b> Connectors with health checks. Credentials are encrypted and never shown again after saving.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/07-automations.png" alt="Automations"></td>
    <td><img src="docs/screenshots/09-memory.png" alt="Memory"></td>
  </tr>
  <tr>
    <td><b>Automations.</b> Triggers (schedule, event, webhook) and actions (create task, notify), with run history.</td>
    <td><b>Organizational memory.</b> Documents with visibility per company, department or role, enforced in the database, not in the prompt.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/10-permissions.png" alt="Permissions"></td>
    <td><img src="docs/screenshots/11-audit.png" alt="Audit"></td>
  </tr>
  <tr>
    <td><b>Roles and permissions.</b> Every role is a set of permissions the backend checks on every request.</td>
    <td><b>Audit log.</b> Who did what, when, and with what result: people, agents and the system.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/12-white-label.png" alt="White label"></td>
    <td><img src="docs/screenshots/13-platform-console.png" alt="Platform console"></td>
  </tr>
  <tr>
    <td><b>White label.</b> Name, logo, colors, language, time zone and a custom domain verified by DNS, with live preview.</td>
    <td><b>Platform console.</b> For whoever runs the installation: create and suspend companies. It sees metadata only, never conversations, memory or tasks. Requires an authenticator code (TOTP).</td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/14-desktop-mac.png" width="70%" alt="Mascote desktop app on macOS"><br>
  <b>Native desktop app (macOS shown).</b> On first launch you enter your company's Mascote address; after that it opens straight into the app.
</p>

---

## 🧭 How it works

```mermaid
flowchart LR
    subgraph Clients
        W[Web app<br/>Next.js]
        D[Desktop apps<br/>macOS · Windows]
    end
    subgraph Server
        API[API<br/>FastAPI]
        WK[Worker<br/>tasks · automations · BI · notifications]
        DB[(PostgreSQL + pgvector<br/>Row Level Security)]
    end
    LLM[LLM provider<br/>Claude · Ollama · mock]
    EXT[Company systems<br/>monday · Google · WhatsApp · REST · SQL · MCP]

    W --> API
    D --> W
    API --> DB
    WK --> DB
    API --> LLM
    WK --> LLM
    WK --> EXT
    API -. read-only tools .-> EXT
```

- **API** (FastAPI, plain SQL, no ORM): authentication, permissions, the assistant loop and every screen.
- **Worker** (same codebase, `python -m app.worker`): runs tasks, automations, indicator snapshots, reports,
  notification delivery and domain re-verification. There is no Redis: the queue lives in PostgreSQL
  (`FOR UPDATE SKIP LOCKED`).
- **PostgreSQL** holds everything (pgvector is installed and the memory table has an embedding column, ready
  for semantic search). Tenant isolation is enforced **by the database** with Row Level Security.
- **LLM providers:** Claude (Anthropic API), any Ollama model with tool calling, or a deterministic offline `mock`
  for development and tests. They can be set per company and per agent.

### What happens when you ask the assistant something

```mermaid
sequenceDiagram
    actor U as User
    participant A as Assistant (API)
    participant T as Tool registry
    participant Q as Task engine
    participant H as Approver
    U->>A: "Send the customer the updated proposal"
    A->>T: send_notification (autonomy level 3)
    T-->>A: needs approval → task created, nothing sent
    A-->>U: "Waiting for approval"
    H->>Q: Approve
    Q->>Q: worker runs it as the requester, with the requester's permissions
    Q-->>U: Result + audit entry
```

### Autonomy levels

Every tool an agent can use has a fixed level, enforced in code (the model cannot raise it):

| Level | Kind | What happens |
|:---:|---|---|
| **1** | Read | Runs immediately (e.g. read indicators, search memory). |
| **2** | Internal | Runs immediately and is audited (e.g. create an internal task or note). |
| **3** | Impact | Becomes a task **waiting for approval** (e.g. send a message, change an external system). |
| **4** | Critical | Requires explicit confirmation by an authorized person. |

Approving never executes anything inside the API: it only re-queues the task, and the worker runs it **as the
person who asked**, with that person's permissions.

---

## 🔐 Security model

- **Tenant isolation in the database.** Every tenant table has `FORCE ROW LEVEL SECURITY`; the app connects as a
  role without `BYPASSRLS`, and every query runs inside a transaction bound to one tenant. The platform console
  uses a third role that can only call a few audited functions.
- **Permissions in code, not in prompts.** Memory, tools and indicators are filtered at retrieval time by
  company, department and role. The model never changes its own permissions.
- **Outbound safety (SSRF).** Connector URLs are resolved once, every IP is checked (no private, loopback,
  link-local or metadata ranges) and the connection is pinned to the checked IP, which defeats DNS rebinding.
  Responses are capped at 10 MB / 60 s and compressed bodies are refused. Configured SQL is read-only and
  dangerous functions are rejected.
- **Secrets.** Integration credentials are encrypted (Fernet, rotatable keys); passwords use bcrypt;
  session tokens can be rotated without logging everyone out. Logs never contain request bodies or tokens.
- **Accounts.** Login rate limiting and lockout (shared across replicas through PostgreSQL), mandatory TOTP for
  platform operators, invite links whose token lives in the URL fragment (never sent to servers or logs).
- **Web hardening.** Content Security Policy, `frame-ancestors 'none'`, HSTS when served over HTTPS.
- **Operations.** `/api/ready`, Prometheus `/api/metrics` (token-protected), JSON access logs, encrypted and
  authenticated backups with tested restore.

Six internal security reviews were run during development; findings and fixes are documented in
[`docs/SECURITY.md`](docs/SECURITY.md).

---

## 🚀 Quick start

### 1. Requirements

| Tool | Version |
|---|---|
| Python + [uv](https://docs.astral.sh/uv/) | 3.12+ |
| Node.js | 20+ |
| PostgreSQL with [pgvector](https://github.com/pgvector/pgvector) | 15+ |
| Rust (only for the desktop apps) | stable |

### 2. Backend

```bash
cd backend
uv sync
uv run python -m scripts.bootstrap_db   # creates the `mascote` database, roles and runs migrations
uv run python -m scripts.seed_demo      # two FICTITIOUS companies: aurora and vertice
uv run uvicorn app.main:app --port 8000
```

In a second terminal, start the worker (tasks, automations, indicators, notifications):

```bash
cd backend
uv run python -m app.worker
```

### 3. Web app

```bash
cd web
npm install
npm run dev        # http://localhost:3000
```

### 4. Sign in

| Company | E-mail | Password | Role |
|---|---|---|---|
| `aurora` | `owner@aurora.test` | `mascote-demo-2026` | Owner |
| `aurora` | `comercial@aurora.test` | `mascote-demo-2026` | Sales manager |
| `aurora` | `colab@aurora.test` | `mascote-demo-2026` | Employee |
| `vertice` | `owner@vertice.test` | `mascote-demo-2026` | Owner |

These are development-only demo accounts. Try signing in as different roles to see permissions change what
each person sees.

### 5. (Optional) Platform console

```bash
cd backend
uv run python -m scripts.create_operator ops@example.test "Operator" --totp
```

The password is asked in the terminal (never stored in code). `--totp` prints an `otpauth://` link once: add it
to an authenticator app. Then open `http://localhost:3000/plataforma`.

### 6. (Optional) Use a real model

By default the assistant uses the offline `mock` provider, which only repeats tool results. To use Claude:

```bash
ant auth login                     # or set ANTHROPIC_API_KEY
export MASCOTE_DEFAULT_PROVIDER=anthropic
```

For local models: `MASCOTE_DEFAULT_PROVIDER=ollama` and `MASCOTE_OLLAMA_MODEL=<a model with tool calling>`.

### Run with Docker

```bash
cp .env.example .env     # fill in every secret
docker compose up --build
docker compose exec api python -m scripts.seed_demo
```

Production deployment, TLS proxy, backups and key rotation: [`docs/OPERATIONS.md`](docs/OPERATIONS.md).

### Tests

```bash
cd backend && uv run pytest -q                                 # 134 tests, creates `mascote_test`
cd web && npx tsc --noEmit && npx eslint . && npm run build
cd desktop && cargo test --manifest-path src-tauri/Cargo.toml
```

---

## 🖥️ Desktop apps (macOS & Windows)

The [`desktop/`](desktop/README.md) folder contains a native app built with [Tauri 2](https://tauri.app) (WebKit
on macOS, WebView2 on Windows). Installers are only a few megabytes.

- **First launch:** enter your company's Mascote address, e.g. `https://mascote.yourcompany.com`. It is saved on
  the computer; change it later from **Mascote → Trocar servidor…** (⌘⇧S / Ctrl+Shift+S).
- **Safe by default:** only `https://` addresses (plain `http://` only for `localhost`), the window never leaves
  your server (other links open in the browser), and the remote page gets no access to native functions.

**Getting the installers:** the GitHub Actions workflow **Apps de desktop** builds a universal macOS `.dmg`
(Apple Silicon + Intel) and Windows `.msi` / `.exe`. Run it from *Actions → Apps de desktop → Run workflow* and
download from *Artifacts*, or push a tag like `v0.1.0` to attach them to a release.

> The installers are not code-signed yet. On macOS, open the app the first time with right-click → *Open*;
> on Windows, SmartScreen asks for *More info → Run anyway*.

Build locally:

```bash
cd desktop
npm install
npx tauri dev      # run the app against your local web app (http://localhost:3000)
npx tauri build    # Mascote.app + .dmg on macOS, .msi + .exe on Windows
```

---

## 🗂️ Project layout

```
mascote/
├── backend/            FastAPI API + worker (Python)
│   ├── app/api/        routes and RBAC
│   ├── app/ai/         LLM providers, tool registry with autonomy levels, executor
│   ├── app/connectors/ integration gateway + SSRF guard
│   ├── app/worker/     task engine
│   ├── app/automation/ schedules, events, webhooks, notification delivery
│   ├── app/bi/         indicators, alerts, reports
│   ├── migrations/     plain SQL migrations (RLS policies included)
│   ├── scripts/        bootstrap, seed, operator, backup/restore, key rotation
│   └── tests/
├── web/                Next.js (App Router) + Tailwind dashboard
├── desktop/            Tauri 2 native app for macOS and Windows
├── docs/               architecture, API contract, security, operations, roadmap
└── docker-compose.yml  hardened production-style stack
```

## 📚 Documentation

The detailed docs are in Portuguese:

| Document | What it covers |
|---|---|
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | Components, data flow, design decisions |
| [MULTI_TENANCY.md](docs/MULTI_TENANCY.md) | Database roles, RLS, definer functions |
| [SECURITY.md](docs/SECURITY.md) | Threat model and the six security reviews |
| [API_CONTRACT.md](docs/API_CONTRACT.md) | Every endpoint |
| [INTEGRATIONS.md](docs/INTEGRATIONS.md) | Connectors and how to add one |
| [OPERATIONS.md](docs/OPERATIONS.md) | Deployment, backup/restore, key rotation |
| [ROADMAP.md](docs/ROADMAP.md) · [PROGRESS.md](docs/PROGRESS.md) | What is done and what comes next |

## 🗺️ What's next

User MFA for company accounts · semantic memory search with embeddings · Google sign-in from the UI · real
e-mail delivery · signed desktop installers · an external penetration test. See
[ROADMAP.md](docs/ROADMAP.md).
