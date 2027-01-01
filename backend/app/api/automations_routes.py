"""Automations (schedules, events, webhooks), notification inbox/outbox and notification policy."""
import hashlib
import hmac
import json
import secrets
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from app.automation import engine
from app.automation.cron import CronError
from app.automation.cron import validate as validate_cron
from app.core.audit import audit
from app.core.db import tenant_tx
from app.core.netinfo import client_ip
from app.core.permissions import approval_permission
from app.core.ratelimit import limiter
from app.services.context import Principal

from .deps import current_principal, require

router = APIRouter(prefix="/api")
COLS = ("a.id, a.name, a.description, a.enabled, a.trigger, a.conditions, a.action, a.min_interval_minutes, "
        "a.requires_approval, a.approved_by, a.approved_at, ap.name AS approved_by_name, a.department_id, "
        "a.created_by, cu.name AS created_by_name, a.next_run_at, a.last_run_at, a.last_status, a.paused_reason, "
        "a.created_at, a.updated_at")
FROM = "FROM automations a JOIN users cu ON cu.id = a.created_by LEFT JOIN users ap ON ap.id = a.approved_by"
PRESETS = [("Todo dia útil às 08:00", "0 8 * * 1-5"), ("Todo dia às 18:00", "0 18 * * *"),
           ("Toda segunda às 09:00", "0 9 * * 1"), ("A cada hora (horário comercial)", "0 8-18 * * 1-5"),
           ("Todo dia 1º às 08:00", "0 8 1 * *")]


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _out(row: dict) -> dict:
    return {**row, "status": engine.status_of(row)}


def _scope_ok(p: Principal, a: dict) -> bool:
    return p.can("tasks.read_all") or (a["department_id"] is not None and a["department_id"] == p.department_id)


def _load(conn, p: Principal, aid, manage: bool = False, lock: bool = False) -> dict:
    a = conn.execute("SELECT * FROM automations WHERE id=%s" + (" FOR UPDATE" if lock else ""), (aid,)).fetchone()
    if not a or not _scope_ok(p, a):
        raise HTTPException(404, "automação não encontrada")
    if manage and not p.can("automations.manage"):
        raise HTTPException(403, "permissão necessária: automations.manage")
    return a


def _get(conn, aid) -> dict:
    return _out(conn.execute(f"SELECT {COLS} {FROM} WHERE a.id=%s", (aid,)).fetchone())


# ---------------- validation ----------------
class AutomationIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    description: str = Field(default="", max_length=1000)
    trigger: dict[str, Any]
    conditions: list[dict[str, Any]] = Field(default_factory=list, max_length=10)
    action: dict[str, Any]
    min_interval_minutes: int = Field(default=0, ge=0, le=10080)
    enabled: bool = True


class AutomationPatch(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=120)
    description: str | None = Field(default=None, max_length=1000)
    trigger: dict[str, Any] | None = None
    conditions: list[dict[str, Any]] | None = Field(default=None, max_length=10)
    action: dict[str, Any] | None = None
    min_interval_minutes: int | None = Field(default=None, ge=0, le=10080)
    enabled: bool | None = None


def _bad(msg: str):
    raise HTTPException(422, msg)


def _scalar(v) -> bool:
    return isinstance(v, (str, int, float, bool)) and len(str(v)) <= 200


def _validate(conn, p: Principal, trigger: dict, conditions: list, action: dict, tz: str) -> tuple[dict, list, dict]:
    # trigger
    kind = trigger.get("type")
    if kind == "schedule":
        tzname = trigger.get("timezone") or tz
        try:
            validate_cron(str(trigger.get("cron", "")), tzname)
        except CronError as e:
            _bad(f"agendamento inválido: {e}")
        trigger = {"type": "schedule", "cron": " ".join(str(trigger["cron"]).split()),
                   **({"timezone": trigger["timezone"]} if trigger.get("timezone") else {})}
    elif kind == "event":
        if trigger.get("event") not in dict(engine.EVENT_TYPES):
            _bad("tipo de evento desconhecido")
        flt = trigger.get("filter") or {}
        if not isinstance(flt, dict) or len(flt) > 10 or not all(_scalar(v) for v in flt.values()):
            _bad("filtro de evento inválido")
        trigger = {"type": "event", "event": trigger["event"], **({"filter": flt} if flt else {})}
    elif kind == "webhook":
        trigger = {"type": "webhook"}
    else:
        _bad("gatilho deve ser schedule, event ou webhook")
    # conditions
    out_c = []
    for c in conditions:
        src, op = c.get("source"), c.get("op", "==")
        if op not in engine.OPS or not _scalar(c.get("value")) or not isinstance(c.get("path"), str) \
                or not 1 <= len(c["path"]) <= 200:
            _bad("condição inválida (path, op e value são obrigatórios)")
        if src == "payload":
            if kind == "schedule":
                _bad("condições de payload só valem para gatilhos de evento ou webhook")
            out_c.append({"source": "payload", "path": c["path"], "op": op, "value": c["value"]})
        elif src == "capability":
            from app.connectors.registry import build
            try:
                row = conn.execute("SELECT * FROM integrations WHERE id=%s", (str(UUID(str(c.get("integration_id")))),)
                                   ).fetchone()
            except ValueError:
                row = None
            if not row:
                _bad("integração da condição não encontrada")
            if not p.can("integrations.query"):
                raise HTTPException(403, "permissão necessária: integrations.query")
            try:
                cap = build(row).list_capabilities().get(c.get("capability", ""))
            except Exception:  # noqa: BLE001
                cap = None
            if cap is None or cap.level > 1:
                _bad("a condição precisa de uma capacidade de leitura (nível 1) da integração")
            params = c.get("params") or {}
            if not isinstance(params, dict) or not all(_scalar(v) for v in params.values()):
                _bad("parâmetros da condição inválidos")
            out_c.append({"source": "capability", "integration_id": str(row["id"]), "capability": cap.name,
                          "params": params, "path": c["path"], "op": op, "value": c["value"]})
        else:
            _bad("fonte da condição deve ser payload ou capability")
    # action
    if action.get("type") == "task":
        from app.ai.executor import _resolve_agent
        obj = str(action.get("objective") or "").strip()
        if not 3 <= len(obj) <= 4000:
            _bad("objetivo da tarefa deve ter entre 3 e 4000 caracteres")
        if not p.can("tasks.create"):
            raise HTTPException(403, "permissão necessária: tasks.create")
        try:
            agent = _resolve_agent(conn, p, str(action["agent_id"]) if action.get("agent_id") else None)
        except PermissionError as e:
            raise HTTPException(403, str(e)) from None
        action = {"type": "task", "objective": obj, **({"agent_id": str(agent["id"])} if action.get("agent_id") else {})}
    elif action.get("type") in ("notify", "report"):
        if action.get("channel", "dashboard") not in ("dashboard", "whatsapp", "email"):
            _bad("canal inválido")
        if action.get("priority", "normal") not in ("low", "normal", "high", "critical"):
            _bad("prioridade inválida")
        msg = str(action.get("message") or "")
        report_id = None
        if action["type"] == "report":
            from app.bi.engine import can_see
            try:
                rep = conn.execute("SELECT id, department_id FROM reports WHERE id=%s",
                                   (str(UUID(str(action.get("report_id")))),)).fetchone()
            except ValueError:
                rep = None
            if not rep or not can_see(p, rep):
                _bad("relatório inexistente ou fora do seu escopo")
            if not (p.can("reports.read") or p.can("reports.manage")):
                raise HTTPException(403, "permissão necessária: reports.read")
            report_id = str(rep["id"])
        elif not 1 <= len(msg) <= 2000 or len(str(action.get("title") or "")) > 200:
            _bad("mensagem (1–2000) e título (até 200) obrigatórios")
        rec = action.get("recipients") or {}
        spec = {}
        try:
            if rec.get("user_ids"):
                spec["user_ids"] = [str(UUID(str(u))) for u in rec["user_ids"]][:200]
            if rec.get("department_id"):
                spec["department_id"] = str(UUID(str(rec["department_id"])))
        except ValueError:
            _bad("destinatários inválidos")
        if rec.get("role"):
            if rec["role"] not in ("owner", "manager", "employee"):
                _bad("perfil de destinatário inválido")
            spec["role"] = rec["role"]
        if not engine.resolve_recipients(conn, p, spec):
            _bad("nenhum destinatário válido (fora do seu departamento exige tasks.read_all)")
        if report_id:
            action = {"type": "report", "report_id": report_id, "channel": action.get("channel", "dashboard"),
                      "priority": action.get("priority", "normal"), "recipients": spec}
        else:
            action = {"type": "notify", "channel": action.get("channel", "dashboard"),
                      "priority": action.get("priority", "normal"), "title": str(action.get("title") or "")[:200],
                      "message": msg, "recipients": spec}
    else:
        _bad("ação deve ser task, notify ou report")
    return trigger, out_c, action


def _requires_approval(action: dict) -> bool:
    return action["type"] in ("notify", "report") and action["channel"] != "dashboard"


def _tz(conn, p) -> str:
    return conn.execute("SELECT timezone FROM tenants WHERE id=%s", (p.tenant_id,)).fetchone()["timezone"]


# ---------------- routes ----------------
@router.get("/automations/meta")
def meta(p: Principal = Depends(require("automations.read"))):
    with tenant_tx(p.tenant_id) as conn:
        tz = _tz(conn, p)
    return {"timezone": tz, "event_types": [{"type": t, "label": lbl} for t, lbl in engine.EVENT_TYPES],
            "channels": ["dashboard", "whatsapp", "email"], "presets": [{"label": lbl, "cron": c} for lbl, c in PRESETS],
            "ops": sorted(engine.OPS), "roles": ["owner", "manager", "employee"]}


@router.get("/automations")
def list_automations(p: Principal = Depends(require("automations.read"))):
    sql, args = f"SELECT {COLS} {FROM}", []
    if not p.can("tasks.read_all"):
        sql += " WHERE a.department_id = %s"
        args.append(p.department_id)
    with tenant_tx(p.tenant_id) as conn:
        return [_out(r) for r in conn.execute(sql + " ORDER BY a.name", args).fetchall()]


@router.get("/automations/{aid}")
def get_automation(aid: UUID, p: Principal = Depends(require("automations.read"))):
    with tenant_tx(p.tenant_id) as conn:
        _load(conn, p, aid)
        runs = conn.execute("SELECT id, trigger_kind, scheduled_for, status, reason, attempts, task_id, notifications, "
                            "started_at, finished_at FROM automation_runs WHERE automation_id=%s "
                            "ORDER BY created_at DESC LIMIT 50", (aid,)).fetchall()
        return {**_get(conn, aid), "runs": runs}


@router.post("/automations", status_code=201)
def create_automation(body: AutomationIn, p: Principal = Depends(require("automations.manage"))):
    token = None
    with tenant_tx(p.tenant_id) as conn:
        tz = _tz(conn, p)
        trigger, conds, action = _validate(conn, p, body.trigger, body.conditions, body.action, tz)
        if conn.execute("SELECT 1 FROM automations WHERE name=%s", (body.name,)).fetchone():
            raise HTTPException(409, "já existe uma automação com este nome")
        if trigger["type"] == "webhook":
            token = secrets.token_urlsafe(32)
        row = conn.execute(
            "INSERT INTO automations (tenant_id, name, description, enabled, trigger, conditions, action, "
            "min_interval_minutes, requires_approval, webhook_token_hash, department_id, created_by) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *",
            (p.tenant_id, body.name, body.description, body.enabled, json.dumps(trigger), json.dumps(conds),
             json.dumps(action), body.min_interval_minutes, _requires_approval(action),
             _hash(token) if token else None, p.department_id, p.user_id)).fetchone()
        conn.execute("UPDATE automations SET next_run_at=%s WHERE id=%s", (engine.next_fire(row, tz), row["id"]))
        audit(conn, p.tenant_id, "automation.create", user_id=p.user_id, resource=f"automation:{row['id']}",
              details={"name": body.name, "trigger": trigger["type"], "action": action["type"],
                       "requires_approval": row["requires_approval"]})
        out = _get(conn, row["id"])
    return {**out, **({"webhook_token": token} if token else {})}


@router.patch("/automations/{aid}")
def patch_automation(aid: UUID, body: AutomationPatch, p: Principal = Depends(current_principal)):
    with tenant_tx(p.tenant_id) as conn:
        a = _load(conn, p, aid, manage=True, lock=True)
        tz = _tz(conn, p)
        changes: dict[str, Any] = {k: v for k, v in body.model_dump(exclude_none=True).items()
                                   if k in ("name", "description", "min_interval_minutes", "enabled")}
        behavior = any(x is not None for x in (body.trigger, body.conditions, body.action))
        if behavior:
            trigger, conds, action = _validate(conn, p, body.trigger if body.trigger is not None else a["trigger"],
                                               body.conditions if body.conditions is not None else a["conditions"],
                                               body.action if body.action is not None else a["action"], tz)
            # Behavior changed: the editor becomes the owner the automation runs as, and approval resets.
            changes.update(trigger=json.dumps(trigger), conditions=json.dumps(conds), action=json.dumps(action),
                           requires_approval=_requires_approval(action), approved_by=None, approved_at=None,
                           created_by=p.user_id, department_id=p.department_id)
            if trigger["type"] != "webhook":
                changes["webhook_token_hash"] = None
        if body.enabled:
            changes["paused_reason"] = None
        if changes:
            sets = ", ".join(f"{k}=%s" for k in changes)
            conn.execute(f"UPDATE automations SET {sets}, updated_at=now() WHERE id=%s", [*changes.values(), aid])
        row = conn.execute("SELECT * FROM automations WHERE id=%s", (aid,)).fetchone()
        conn.execute("UPDATE automations SET next_run_at=%s WHERE id=%s", (engine.next_fire(row, tz), aid))
        audit(conn, p.tenant_id, "automation.update", user_id=p.user_id, resource=f"automation:{aid}",
              details={"fields": sorted(body.model_dump(exclude_none=True)), "approval_reset": behavior and
                       row["requires_approval"]})
        return _get(conn, aid)


class ApproveIn(BaseModel):
    updated_at: datetime  # the version the approver reviewed; edits made since then are not approved


@router.post("/automations/{aid}/approve")
def approve_automation(aid: UUID, body: ApproveIn, p: Principal = Depends(current_principal)):
    deny = None
    with tenant_tx(p.tenant_id) as conn:
        a = _load(conn, p, aid, lock=True)
        needed = approval_permission(3)
        if not a["requires_approval"] or a["approved_by"]:
            deny = (409, "esta automação não aguarda aprovação")
        elif not p.can(needed):
            deny = (403, f"permissão necessária: {needed}")
        elif a["created_by"] == p.user_id:
            deny = (403, "automações com envio externo exigem aprovação de outra pessoa")
        elif abs((a["updated_at"] - body.updated_at).total_seconds()) > 0.001:
            deny = (409, "a automação foi alterada desde que você a revisou; recarregue antes de aprovar")
        if deny:
            audit(conn, p.tenant_id, "automation.approve", outcome="denied", user_id=p.user_id,
                  resource=f"automation:{aid}", details={"reason": deny[1]})
        else:
            conn.execute("UPDATE automations SET approved_by=%s, approved_at=now() WHERE id=%s", (p.user_id, aid))
            audit(conn, p.tenant_id, "automation.approve", user_id=p.user_id, resource=f"automation:{aid}",
                  details={"action": a["action"]})
            out = _get(conn, aid)
    if deny:
        raise HTTPException(*deny)
    return out


@router.post("/automations/{aid}/run")
def run_now(aid: UUID, p: Principal = Depends(current_principal)):
    with tenant_tx(p.tenant_id) as conn:
        _load(conn, p, aid, manage=True)
        r = conn.execute("INSERT INTO automation_runs (tenant_id, automation_id, trigger_kind, scheduled_for) "
                         "VALUES (%s,%s,'manual',now()) RETURNING id", (p.tenant_id, aid)).fetchone()
        audit(conn, p.tenant_id, "automation.run_manual", user_id=p.user_id, resource=f"automation:{aid}")
    return {"run_id": r["id"], "status": "pending"}


@router.post("/automations/{aid}/webhook-token")
def rotate_token(aid: UUID, p: Principal = Depends(current_principal)):
    with tenant_tx(p.tenant_id) as conn:
        a = _load(conn, p, aid, manage=True, lock=True)
        if a["trigger"].get("type") != "webhook":
            raise HTTPException(409, "automação não usa webhook")
        token = secrets.token_urlsafe(32)
        conn.execute("UPDATE automations SET webhook_token_hash=%s WHERE id=%s", (_hash(token), aid))
        audit(conn, p.tenant_id, "automation.webhook_token_rotated", user_id=p.user_id, resource=f"automation:{aid}")
    return {"webhook_token": token}


MAX_HOOK_BYTES = 64 * 1024
# Daily caps per automation: webhook -> task spends LLM budget, so it is much tighter.
HOOK_DAILY_CAP = {"task": 100, "notify": 500, "report": 50}


async def _read_capped(request: Request) -> bytes:
    if int(request.headers.get("content-length") or 0) > MAX_HOOK_BYTES:
        raise HTTPException(413, "payload muito grande")
    buf = bytearray()
    async for chunk in request.stream():
        buf += chunk
        if len(buf) > MAX_HOOK_BYTES:
            raise HTTPException(413, "payload muito grande")
    return bytes(buf)


@router.post("/hooks/{aid}", status_code=202)
async def inbound_hook(aid: UUID, request: Request):
    # NOTE: behind a reverse proxy the peer is the proxy; deploy with uvicorn --proxy-headers and
    # --forwarded-allow-ips, or set MASCOTE_CLIENT_IP_HEADER, so the real client IP is used here.
    ip = client_ip(request)
    if not limiter.allow(f"hook-ip:{ip}", 120):
        raise HTTPException(429, "muitas requisições")
    token = request.headers.get("x-mascote-hook-token", "")
    body = await _read_capped(request)
    with tenant_tx(None) as conn:
        tenant_id = conn.execute("SELECT mascote_resolve_hook(%s) AS t", (aid,)).fetchone()["t"]
    if tenant_id is None or not token:
        raise HTTPException(404, "não encontrado")
    accepted, deny = False, (404, "não encontrado")
    with tenant_tx(tenant_id) as conn:
        a = conn.execute("SELECT * FROM automations WHERE id=%s", (aid,)).fetchone()
        authed = bool(a and a["webhook_token_hash"] and hmac.compare_digest(a["webhook_token_hash"], _hash(token)))
        payload = None
        if authed:  # parse only after authentication
            try:
                payload = json.loads(body or b"{}")
            except (ValueError, RecursionError):
                payload = None
            if not isinstance(payload, dict):
                deny = (422, "o payload deve ser um objeto JSON")
            elif not limiter.allow(f"hook:{aid}", 30):  # counted only for authenticated calls
                deny = (429, "muitas requisições para esta automação")
            elif conn.execute("SELECT count(*) AS c FROM automation_runs WHERE automation_id=%s AND "
                              "trigger_kind='webhook' AND created_at > now() - interval '24 hours'",
                              (aid,)).fetchone()["c"] >= HOOK_DAILY_CAP[a["action"]["type"]]:
                deny = (429, "limite diário de chamadas desta automação atingido")
            else:
                conn.execute("INSERT INTO automation_runs (tenant_id, automation_id, trigger_kind, payload) "
                             "VALUES (%s,%s,'webhook',%s)", (tenant_id, aid, json.dumps(payload)))
                accepted = True
        audit(conn, tenant_id, "automation.webhook", outcome="success" if accepted else "denied", actor_type="system",
              resource=f"automation:{aid}", details={"ip": ip, "bytes": len(body),
                                                     **({} if accepted else {"reason": deny[1]})})
    if not accepted:
        raise HTTPException(*deny)
    return {"accepted": True}


# ---------------- notifications ----------------
NCOLS = ("id, channel, priority, title, body, status, simulated, attempts, deliver_after, error, read_at, "
         "automation_id, task_id, link, created_at, sent_at")


@router.get("/notifications")
def notifications(all: int = 0, p: Principal = Depends(current_principal)):
    with tenant_tx(p.tenant_id) as conn:
        if all:
            if not p.can("audit.read"):
                raise HTTPException(403, "permissão necessária: audit.read")
            return conn.execute(f"SELECT {NCOLS}, recipient_user_id FROM notifications "
                                "ORDER BY created_at DESC LIMIT 200").fetchall()
        return conn.execute(f"SELECT {NCOLS} FROM notifications WHERE recipient_user_id=%s "
                            "ORDER BY created_at DESC LIMIT 100", (p.user_id,)).fetchall()


@router.get("/notifications/unread-count")
def unread_count(p: Principal = Depends(current_principal)):
    with tenant_tx(p.tenant_id) as conn:
        return conn.execute("SELECT count(*) AS count FROM notifications WHERE recipient_user_id=%s "
                            "AND channel='dashboard' AND status='delivered' AND read_at IS NULL",
                            (p.user_id,)).fetchone()


@router.post("/notifications/read-all")
def read_all(p: Principal = Depends(current_principal)):
    with tenant_tx(p.tenant_id) as conn:
        n = conn.execute("UPDATE notifications SET read_at=now() WHERE recipient_user_id=%s AND read_at IS NULL",
                         (p.user_id,)).rowcount
    return {"updated": n}


@router.post("/notifications/{nid}/read")
def read_one(nid: UUID, p: Principal = Depends(current_principal)):
    with tenant_tx(p.tenant_id) as conn:
        r = conn.execute("UPDATE notifications SET read_at=coalesce(read_at, now()) WHERE id=%s AND recipient_user_id=%s "
                         "RETURNING id, read_at", (nid, p.user_id)).fetchone()
    if not r:
        raise HTTPException(404, "notificação não encontrada")
    return r


class PolicyIn(BaseModel):
    quiet_hours: dict[str, str] | None = None
    max_per_user_per_hour: int = Field(default=20, ge=1, le=1000)
    whatsapp_integration_id: UUID | None = None
    email_mode: str = "dry_run"


def _hhmm(v: str) -> bool:
    try:
        datetime.strptime(v, "%H:%M").replace(tzinfo=UTC)
        return True
    except (TypeError, ValueError):
        return False


@router.get("/settings/notifications")
def get_policy(p: Principal = Depends(require("settings.manage"))):
    with tenant_tx(p.tenant_id) as conn:
        return conn.execute("SELECT notification_policy FROM tenants WHERE id=%s",
                            (p.tenant_id,)).fetchone()["notification_policy"]


@router.put("/settings/notifications")
def put_policy(body: PolicyIn, p: Principal = Depends(require("settings.manage"))):
    if body.quiet_hours is not None and not (_hhmm(body.quiet_hours.get("start", ""))
                                              and _hhmm(body.quiet_hours.get("end", ""))):
        raise HTTPException(422, "horário de silêncio deve usar HH:MM")
    if body.email_mode != "dry_run":
        raise HTTPException(422, "somente o modo de simulação de e-mail está disponível")
    with tenant_tx(p.tenant_id) as conn:
        if body.whatsapp_integration_id and not conn.execute(
                "SELECT 1 FROM integrations WHERE id=%s AND kind='whatsapp_evolution'",
                (body.whatsapp_integration_id,)).fetchone():
            raise HTTPException(422, "integração WhatsApp não encontrada")
        policy = {"quiet_hours": ({"start": body.quiet_hours["start"], "end": body.quiet_hours["end"]}
                                  if body.quiet_hours else None),
                  "max_per_user_per_hour": body.max_per_user_per_hour,
                  "whatsapp_integration_id": str(body.whatsapp_integration_id) if body.whatsapp_integration_id else None,
                  "email_mode": "dry_run"}
        conn.execute("UPDATE tenants SET notification_policy=%s WHERE id=%s", (json.dumps(policy), p.tenant_id))
        audit(conn, p.tenant_id, "settings.notifications", user_id=p.user_id, details=policy)
    return policy
