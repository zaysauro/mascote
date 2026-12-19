"""BI: indicators (with snapshot history), reports, report runs/exports, platform monitoring."""
from __future__ import annotations

import json
import re
from datetime import datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field

from app.api.deps import current_principal
from app.automation.cron import CronError
from app.automation.cron import validate as validate_cron
from app.bi import engine as bi
from app.connectors.access import numeric_leaves, read_capability
from app.connectors.base import ConnectorError
from app.core.audit import audit
from app.core.ratelimit import limiter
from app.core.db import tenant_tx
from app.services.context import Principal

router = APIRouter(prefix="/api", tags=["bi"])

UNIT_RE = re.compile(r"^[\w%$€£R\s/.\-]{0,12}$")
PATH_RE = re.compile(r"^[\w\-]+(\.[\w\-]+){0,9}$")


MAX_INDICATORS_PER_TENANT = 300
MAX_REPORT_RUNS_PER_USER_DAY = 50


def _limit(p: Principal, kind: str, per_min: int):
    if not limiter.allow(f"bi:{kind}:{p.user_id}", per_min):
        raise HTTPException(429, "muitas requisições; tente novamente em instantes")


def _need(p: Principal, *perms: str):
    if not any(p.can(x) for x in perms):
        raise HTTPException(403, f"permissão necessária: {' ou '.join(perms)}")


class AlertIn(BaseModel):
    op: Literal[">", ">=", "<", "<=", "==", "!="]
    value: float


class IndicatorIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    description: str = Field("", max_length=1000)
    unit: str = Field("", max_length=12)
    integration_id: UUID
    capability: str = Field(min_length=1, max_length=80)
    params: dict = Field(default_factory=dict)
    path: str = Field(min_length=1, max_length=200)
    direction: Literal["up", "down"] = "up"
    alert: AlertIn | None = None
    refresh_cron: str = "0 * * * *"
    max_age_minutes: int = Field(120, ge=5, le=44640)


class IndicatorPatch(BaseModel):
    name: str | None = Field(None, min_length=2, max_length=120)
    description: str | None = Field(None, max_length=1000)
    unit: str | None = Field(None, max_length=12)
    params: dict | None = None
    path: str | None = Field(None, min_length=1, max_length=200)
    direction: Literal["up", "down"] | None = None
    alert: AlertIn | None = None
    clear_alert: bool = False
    refresh_cron: str | None = None
    max_age_minutes: int | None = Field(None, ge=5, le=44640)


def _tz(conn, p):
    return conn.execute("SELECT timezone FROM tenants WHERE id=%s", (p.tenant_id,)).fetchone()["timezone"]


def _check_shape(conn, p, unit, path, params, cron):
    if unit is not None and not UNIT_RE.match(unit):
        raise HTTPException(422, "unidade inválida")
    if path is not None and not PATH_RE.match(path):
        raise HTTPException(422, "caminho inválido (ex.: Comercial.leads_novos)")
    if params is not None and (len(params) > 10 or not all(
            isinstance(v, (str, int, float, bool)) and len(str(v)) <= 200 for v in params.values())):
        raise HTTPException(422, "parâmetros inválidos")
    if cron is not None:
        try:
            validate_cron(cron, _tz(conn, p), min_spacing_minutes=15)
        except CronError as e:
            raise HTTPException(422, f"agendamento inválido: {e}") from None


def _probe(conn, p, integration_id, capability, params):
    try:
        return read_capability(conn, p, integration_id, capability, params)
    except PermissionError as e:
        raise HTTPException(403, str(e)) from None
    except (ConnectorError, ValueError) as e:
        raise HTTPException(422, f"falha ao consultar a integração: {e}") from None


def _indicator_out(conn, ind: dict) -> dict:
    meta = conn.execute(
        "SELECT i.name AS integration_name, d.name AS department_name, u.name AS created_by_name "
        "FROM indicators x JOIN integrations i ON i.id=x.integration_id LEFT JOIN departments d "
        "ON d.id=x.department_id LEFT JOIN users u ON u.id=x.created_by WHERE x.id=%s", (ind["id"],)).fetchone()
    return {"id": ind["id"], "name": ind["name"], "description": ind["description"], "unit": ind["unit"],
            "integration_id": ind["integration_id"], "capability": ind["capability"], "params": ind["params"],
            "path": ind["path"], "direction": ind["direction"], "alert": ind["alert"],
            "refresh_cron": ind["refresh_cron"], "max_age_minutes": ind["max_age_minutes"],
            "department_id": ind["department_id"], **dict(meta), **bi.latest_view(conn, ind),
            "last_error": ind["last_error"], "last_error_at": ind["last_error_at"],
            "next_refresh_at": ind["next_refresh_at"], "created_at": ind["created_at"],
            "updated_at": ind["updated_at"]}


def _load_ind(conn, p, iid, lock=False) -> dict:
    ind = conn.execute("SELECT * FROM indicators WHERE id=%s" + (" FOR UPDATE" if lock else ""),
                       (iid,)).fetchone()
    if not ind or not bi.can_see(p, ind):
        raise HTTPException(404, "indicador não encontrado")
    return ind


# ---------------- indicators ----------------
@router.get("/indicators")
def list_indicators(p: Principal = Depends(current_principal)):
    _need(p, "reports.read", "reports.manage")
    with tenant_tx(p.tenant_id) as conn:
        rows = conn.execute("SELECT * FROM indicators ORDER BY name").fetchall()
        return [_indicator_out(conn, r) for r in rows if bi.can_see(p, r)]


@router.get("/indicators/discover")
def discover(integration_id: UUID, capability: str, params: str = "{}",
             p: Principal = Depends(current_principal)):
    _need(p, "reports.manage")
    _limit(p, "discover", 20)
    try:
        prm = json.loads(params)
    except ValueError:
        raise HTTPException(422, "params deve ser JSON") from None
    with tenant_tx(p.tenant_id) as conn:
        _check_shape(conn, p, None, None, prm if isinstance(prm, dict) else {"x": []}, None)
        res = _probe(conn, p, integration_id, capability, prm)
    return {"paths": numeric_leaves(res.data), "source": res.source, "period": res.period,
            "fictitious": res.is_fictitious}


@router.get("/indicators/{iid}")
def get_indicator(iid: UUID, p: Principal = Depends(current_principal)):
    _need(p, "reports.read", "reports.manage")
    with tenant_tx(p.tenant_id) as conn:
        return _indicator_out(conn, _load_ind(conn, p, iid))


@router.get("/indicators/{iid}/series")
def series(iid: UUID, days: int = Query(30, ge=1, le=365), p: Principal = Depends(current_principal)):
    _need(p, "reports.read", "reports.manage")
    with tenant_tx(p.tenant_id) as conn:
        ind = _load_ind(conn, p, iid)
        rows = conn.execute(
            "SELECT value, captured_at, alert FROM (SELECT * FROM indicator_snapshots WHERE indicator_id=%s AND "
            "definition_version=%s AND captured_at > now() - make_interval(days => %s) "
            "ORDER BY captured_at DESC LIMIT 500) s ORDER BY captured_at",
            (iid, ind["definition_version"], days)).fetchall()
    return [{"value": float(r["value"]), "captured_at": r["captured_at"], "alert": r["alert"]} for r in rows]


@router.post("/indicators", status_code=201)
def create_indicator(body: IndicatorIn, p: Principal = Depends(current_principal)):
    _need(p, "reports.manage")
    _limit(p, "probe", 20)
    with tenant_tx(p.tenant_id) as conn:
        _check_shape(conn, p, body.unit, body.path, body.params, body.refresh_cron)
        res = _probe(conn, p, body.integration_id, body.capability, body.params)
        from app.connectors.access import get_path
        if bi.as_number(get_path(res.data, body.path)) is None:
            raise HTTPException(422, f"o caminho '{body.path}' não retorna um número nesta consulta")
        if conn.execute("SELECT 1 FROM indicators WHERE name=%s", (body.name,)).fetchone():
            raise HTTPException(409, "já existe um indicador com esse nome")
        if conn.execute("SELECT count(*) AS c FROM indicators").fetchone()["c"] >= MAX_INDICATORS_PER_TENANT:
            raise HTTPException(409, f"limite de {MAX_INDICATORS_PER_TENANT} indicadores por empresa atingido")
        ind = conn.execute(
            "INSERT INTO indicators (tenant_id, name, description, unit, integration_id, capability, params, path, "
            "direction, alert, refresh_cron, max_age_minutes, department_id, created_by, next_refresh_at) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,now()) RETURNING *",
            (p.tenant_id, body.name, body.description, body.unit, body.integration_id, body.capability,
             json.dumps(body.params), body.path, body.direction,
             json.dumps(body.alert.model_dump()) if body.alert else None, body.refresh_cron,
             body.max_age_minutes, p.department_id, p.user_id)).fetchone()
        audit(conn, p.tenant_id, "indicator.create", user_id=p.user_id, resource=f"indicator:{ind['id']}",
              details={"name": body.name, "capability": body.capability})
        iid = ind["id"]
    bi.refresh_indicator(p.tenant_id, iid, as_principal=p)  # first snapshot right away
    with tenant_tx(p.tenant_id) as conn:
        return _indicator_out(conn, _load_ind(conn, p, iid))


@router.patch("/indicators/{iid}")
def patch_indicator(iid: UUID, body: IndicatorPatch, p: Principal = Depends(current_principal)):
    _need(p, "reports.manage")
    _limit(p, "probe", 20)
    sets, redefined = [], False
    with tenant_tx(p.tenant_id) as conn:
        ind = _load_ind(conn, p, iid, lock=True)
        _check_shape(conn, p, body.unit, body.path, body.params, body.refresh_cron)
        data = body.model_dump(exclude_unset=True, exclude={"clear_alert", "alert"})
        if "name" in data and conn.execute("SELECT 1 FROM indicators WHERE name=%s AND id<>%s",
                                           (data["name"], iid)).fetchone():
            raise HTTPException(409, "já existe um indicador com esse nome")
        if "params" in data or "path" in data:
            from app.connectors.access import get_path
            res = _probe(conn, p, ind["integration_id"], ind["capability"], data.get("params", ind["params"]))
            if bi.as_number(get_path(res.data, data.get("path", ind["path"]))) is None:
                raise HTTPException(422, "o caminho não retorna um número nesta consulta")
        sets, args = [], []
        for k, v in data.items():
            sets.append(f"{k}=%s")
            args.append(json.dumps(v) if k == "params" else v)
        if body.clear_alert:
            sets += ["alert=NULL", "in_alert=false"]
        elif body.alert is not None:
            sets.append("alert=%s")
            args.append(json.dumps(body.alert.model_dump()))
        redefined = any(k in data and data[k] != ind[k] for k in ("params", "path", "unit"))
        if redefined:  # a different measure: new history, never compared with the old one
            sets += ["definition_version=definition_version+1", "in_alert=false"]
        if "refresh_cron" in data:
            sets.append("next_refresh_at=now()")
        if sets:
            conn.execute(f"UPDATE indicators SET {', '.join(sets)}, updated_at=now() WHERE id=%s", (*args, iid))
            audit(conn, p.tenant_id, "indicator.update", user_id=p.user_id, resource=f"indicator:{iid}",
                  details={"fields": sorted(list(data) + (["alert"] if body.alert or body.clear_alert else [])),
                           "redefined": redefined})
    if sets and redefined:
        bi.refresh_indicator(p.tenant_id, iid, as_principal=p)  # first value of the new definition
    with tenant_tx(p.tenant_id) as conn:
        return _indicator_out(conn, _load_ind(conn, p, iid))


@router.post("/indicators/{iid}/refresh")
def refresh(iid: UUID, p: Principal = Depends(current_principal)):
    _need(p, "reports.manage")
    _limit(p, "refresh", 10)
    with tenant_tx(p.tenant_id) as conn:
        _load_ind(conn, p, iid)
    bi.refresh_indicator(p.tenant_id, iid, as_principal=p)
    with tenant_tx(p.tenant_id) as conn:
        return _indicator_out(conn, _load_ind(conn, p, iid))


# ---------------- reports ----------------
class ReportIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    description: str = Field("", max_length=2000)
    indicator_ids: list[UUID] = Field(min_length=1, max_length=30)
    include_analysis: bool = True
    agent_id: UUID | None = None


class ReportPatch(BaseModel):
    name: str | None = Field(None, min_length=2, max_length=120)
    description: str | None = Field(None, max_length=2000)
    indicator_ids: list[UUID] | None = Field(None, min_length=1, max_length=30)
    include_analysis: bool | None = None
    agent_id: UUID | None = None
    clear_agent: bool = False


def _check_report_refs(conn, p, indicator_ids, agent_id):
    if indicator_ids is not None:
        ids = list(dict.fromkeys(indicator_ids))
        rows = conn.execute("SELECT id, department_id FROM indicators WHERE id = ANY(%s)", (ids,)).fetchall()
        if len(rows) != len(ids) or not all(bi.can_see(p, r) for r in rows):
            raise HTTPException(422, "indicadores inexistentes ou fora do seu escopo")
        indicator_ids[:] = ids
    if agent_id is not None:
        from app.ai.executor import _resolve_agent
        try:
            _resolve_agent(conn, p, str(agent_id))
        except PermissionError as e:
            raise HTTPException(403, str(e)) from None


def _report_out(conn, r: dict) -> dict:
    last = conn.execute("SELECT id, status, created_at FROM report_runs WHERE report_id=%s "
                        "ORDER BY created_at DESC LIMIT 1", (r["id"],)).fetchone()
    who = conn.execute("SELECT name FROM users WHERE id=%s", (r["created_by"],)).fetchone()
    return {"id": r["id"], "name": r["name"], "description": r["description"],
            "indicator_ids": r["indicator_ids"], "include_analysis": r["include_analysis"],
            "agent_id": r["agent_id"], "department_id": r["department_id"],
            "created_by_name": who["name"] if who else None, "last_run": dict(last) if last else None,
            "created_at": r["created_at"], "updated_at": r["updated_at"]}


def _load_report(conn, p, rid, lock=False) -> dict:
    r = conn.execute("SELECT * FROM reports WHERE id=%s" + (" FOR UPDATE" if lock else ""), (rid,)).fetchone()
    if not r or not bi.can_see(p, r):
        raise HTTPException(404, "relatório não encontrado")
    return r


@router.get("/reports")
def list_reports(p: Principal = Depends(current_principal)):
    _need(p, "reports.read", "reports.manage")
    with tenant_tx(p.tenant_id) as conn:
        return [_report_out(conn, r) for r in conn.execute("SELECT * FROM reports ORDER BY name").fetchall()
                if bi.can_see(p, r)]


@router.get("/reports/{rid}")
def get_report(rid: UUID, p: Principal = Depends(current_principal)):
    _need(p, "reports.read", "reports.manage")
    with tenant_tx(p.tenant_id) as conn:
        r = _load_report(conn, p, rid)
        runs = conn.execute("SELECT id, status, trigger, created_at, finished_at FROM report_runs "
                            "WHERE report_id=%s ORDER BY created_at DESC LIMIT 30", (rid,)).fetchall()
        return {**_report_out(conn, r), "runs": [dict(x) for x in runs]}


@router.post("/reports", status_code=201)
def create_report(body: ReportIn, p: Principal = Depends(current_principal)):
    _need(p, "reports.manage")
    with tenant_tx(p.tenant_id) as conn:
        ids = list(body.indicator_ids)
        _check_report_refs(conn, p, ids, body.agent_id)
        if conn.execute("SELECT 1 FROM reports WHERE name=%s", (body.name,)).fetchone():
            raise HTTPException(409, "já existe um relatório com esse nome")
        r = conn.execute(
            "INSERT INTO reports (tenant_id, name, description, indicator_ids, include_analysis, agent_id, "
            "department_id, created_by) VALUES (%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *",
            (p.tenant_id, body.name, body.description, ids, body.include_analysis, body.agent_id,
             p.department_id, p.user_id)).fetchone()
        audit(conn, p.tenant_id, "report.create", user_id=p.user_id, resource=f"report:{r['id']}",
              details={"name": body.name, "indicators": len(ids)})
        return _report_out(conn, r)


@router.patch("/reports/{rid}")
def patch_report(rid: UUID, body: ReportPatch, p: Principal = Depends(current_principal)):
    _need(p, "reports.manage")
    with tenant_tx(p.tenant_id) as conn:
        _load_report(conn, p, rid, lock=True)
        data = body.model_dump(exclude_unset=True, exclude={"clear_agent"})
        ids = list(data["indicator_ids"]) if data.get("indicator_ids") else None
        _check_report_refs(conn, p, ids, data.get("agent_id"))
        if ids is not None:
            data["indicator_ids"] = ids
        if "name" in data and conn.execute("SELECT 1 FROM reports WHERE name=%s AND id<>%s",
                                           (data["name"], rid)).fetchone():
            raise HTTPException(409, "já existe um relatório com esse nome")
        if body.clear_agent:
            data["agent_id"] = None
        if data:
            conn.execute(f"UPDATE reports SET {', '.join(f'{k}=%s' for k in data)}, updated_at=now() "
                         "WHERE id=%s", (*data.values(), rid))
            audit(conn, p.tenant_id, "report.update", user_id=p.user_id, resource=f"report:{rid}",
                  details={"fields": sorted(data)})
        return _report_out(conn, _load_report(conn, p, rid))


@router.post("/reports/{rid}/generate", status_code=202)
def generate(rid: UUID, p: Principal = Depends(current_principal)):
    _need(p, "reports.read", "reports.manage")
    with tenant_tx(p.tenant_id) as conn:
        _load_report(conn, p, rid)
        busy = conn.execute("SELECT count(*) AS c FROM report_runs WHERE requested_by=%s AND status IN "
                            "('pending','running')", (p.user_id,)).fetchone()["c"]
        if busy >= 5:
            raise HTTPException(429, "aguarde a conclusão dos relatórios em andamento")
        today = conn.execute("SELECT count(*) AS c FROM report_runs WHERE requested_by=%s AND trigger='manual' "
                             "AND created_at > now() - interval '24 hours'", (p.user_id,)).fetchone()["c"]
        if today >= MAX_REPORT_RUNS_PER_USER_DAY:
            raise HTTPException(429, "limite diário de relatórios gerados manualmente atingido")
        run = conn.execute("INSERT INTO report_runs (tenant_id, report_id, requested_by) VALUES (%s,%s,%s) "
                           "RETURNING id, status", (p.tenant_id, rid, p.user_id)).fetchone()
        audit(conn, p.tenant_id, "report.requested", user_id=p.user_id, resource=f"report:{rid}",
              details={"run_id": str(run["id"])})
    return {"run_id": run["id"], "status": run["status"]}


def _load_run(conn, p, run_id) -> dict:
    run = conn.execute("SELECT rr.*, r.name AS report_name, r.department_id FROM report_runs rr "
                       "JOIN reports r ON r.id=rr.report_id WHERE rr.id=%s", (run_id,)).fetchone()
    if not run:
        raise HTTPException(404, "execução não encontrada")
    # visible to: the requester, explicit notification recipients, or anyone who can see the report
    recipient = conn.execute("SELECT 1 FROM notifications WHERE recipient_user_id=%s AND link=%s "
                             "AND created_at > now() - interval '30 days'",
                             (p.user_id, f"/relatorios/execucoes/{run_id}")).fetchone()
    if not (run["requested_by"] == p.user_id or recipient or
            ((p.can("reports.read") or p.can("reports.manage")) and bi.can_see(p, run))):
        raise HTTPException(404, "execução não encontrada")
    return run


@router.get("/report-runs/{run_id}")
def get_run(run_id: UUID, p: Principal = Depends(current_principal)):
    with tenant_tx(p.tenant_id) as conn:
        r = _load_run(conn, p, run_id)
    return {k: r[k] for k in ("id", "report_id", "report_name", "status", "trigger", "content_md", "data",
                              "analysis_md", "error", "created_at", "finished_at")}


@router.get("/report-runs/{run_id}/export")
def export_run(run_id: UUID, format: Literal["md", "csv"] = "md", p: Principal = Depends(current_principal)):
    with tenant_tx(p.tenant_id) as conn:
        r = _load_run(conn, p, run_id)
        if r["status"] != "succeeded":
            raise HTTPException(409, "o relatório ainda não foi gerado")
        audit(conn, p.tenant_id, "report.export", user_id=p.user_id, resource=f"report:{r['report_id']}",
              details={"run_id": str(run_id), "format": format})
    stamp = r["finished_at"].strftime("%Y%m%d-%H%M")
    slug = re.sub(r"[^a-z0-9]+", "-", r["report_name"].lower()).strip("-")[:40] or "relatorio"
    if format == "csv":
        body, mime = "\ufeff" + bi.to_csv(r["data"] or []), "text/csv; charset=utf-8"
    else:
        body, mime = r["content_md"] or "", "text/markdown; charset=utf-8"
    return Response(body, media_type=mime,
                    headers={"Content-Disposition": f'attachment; filename="{slug}-{stamp}.{format}"'})


# ---------------- monitoring ----------------
@router.get("/monitoring")
def monitoring(days: int = Query(7, ge=1, le=90), p: Principal = Depends(current_principal)):
    _need(p, "monitoring.read")
    iv = {"d": days}
    with tenant_tx(p.tenant_id) as conn:
        q = lambda sql, one=True: (conn.execute(sql, iv).fetchone() if one  # noqa: E731
                                   else [dict(x) for x in conn.execute(sql, iv).fetchall()])
        since = "now() - make_interval(days => %(d)s)"
        llm = q(f"""SELECT count(*) AS calls, count(*) FILTER (WHERE NOT ok) AS errors,
                     coalesce(sum(input_tokens),0) AS input_tokens, coalesce(sum(output_tokens),0) AS output_tokens,
                     coalesce(sum(cost_usd),0)::float AS cost_usd,
                     coalesce(percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms),0)::int AS latency_p50_ms,
                     coalesce(percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms),0)::int AS latency_p95_ms
                     FROM llm_calls WHERE at > {since}""")
        by_day = q(f"""SELECT to_char(date_trunc('day', at), 'YYYY-MM-DD') AS day, count(*) AS calls,
                        coalesce(sum(cost_usd),0)::float AS cost_usd,
                        coalesce(sum(input_tokens+output_tokens),0) AS tokens
                        FROM llm_calls WHERE at > {since} GROUP BY 1 ORDER BY 1""", one=False)
        by_model = q(f"""SELECT provider, model, count(*) AS calls, coalesce(sum(cost_usd),0)::float AS cost_usd,
                          coalesce(sum(input_tokens+output_tokens),0) AS tokens FROM llm_calls
                          WHERE at > {since} GROUP BY 1,2 ORDER BY 3 DESC LIMIT 20""", one=False)
        tool_out = {r["outcome"]: r["c"] for r in q(
            f"SELECT outcome, count(*) AS c FROM tool_calls WHERE at > {since} GROUP BY 1", one=False)}
        top = q(f"""SELECT tool, count(*) AS calls, count(*) FILTER (WHERE outcome='error') AS errors
                     FROM tool_calls WHERE at > {since} GROUP BY 1 ORDER BY 2 DESC LIMIT 10""", one=False)
        t_status = {r["status"]: r["c"] for r in q(
            f"SELECT status, count(*) AS c FROM tasks WHERE created_at > {since} GROUP BY 1", one=False)}
        t_dur = q(f"""SELECT coalesce(avg(extract(epoch FROM (updated_at - created_at)))
                       FILTER (WHERE status='completed'),0)::float AS avg FROM tasks WHERE created_at > {since}""")
        done = t_status.get("completed", 0) + t_status.get("failed", 0)
        runs = {r["status"]: r["c"] for r in q(
            f"SELECT status, count(*) AS c FROM automation_runs WHERE created_at > {since} GROUP BY 1", one=False)}
        notif = {r["status"]: r["c"] for r in q(
            f"SELECT status, count(*) AS c FROM notifications WHERE created_at > {since} GROUP BY 1", one=False)}
        simulated = q(f"SELECT count(*) AS c FROM notifications WHERE simulated AND created_at > {since}")["c"]
        integ = q("SELECT id, name, kind, status, last_check_at, last_error FROM integrations ORDER BY name",
                  one=False)
        inds = conn.execute("SELECT * FROM indicators").fetchall()
        stale = alerting = 0
        for ind in inds:
            lv = bi.latest_view(conn, ind)["latest"]
            stale += 1 if (lv is None or lv["stale"]) else 0
            alerting += 1 if ind["in_alert"] else 0
    with tenant_tx(None) as conn:
        wk = conn.execute("SELECT max(last_seen) AS hb FROM workers").fetchone()["hb"]
    return {"period_days": days,
            "llm": {**dict(llm), "by_day": by_day, "by_model": by_model},
            "tools": {"calls": sum(tool_out.values()),
                      "by_outcome": {k: tool_out.get(k, 0) for k in ("success", "denied", "error",
                                                                      "pending_approval")}, "top": top},
            "tasks": {"created": sum(t_status.values()), "by_status": t_status, "avg_duration_s": t_dur["avg"],
                      "failure_rate": round(t_status.get("failed", 0) / done, 3) if done else 0},
            "automations": {"runs": sum(runs.values()), "by_status": runs},
            "notifications": {"total": sum(notif.values()), "by_status": notif, "simulated": simulated},
            "integrations": integ,
            "indicators": {"total": len(inds), "stale": stale, "alerting": alerting,
                           "errors": sum(1 for i in inds if i["last_error"])},
            "worker": {"online": bool(wk) and (datetime.now(wk.tzinfo) - wk).total_seconds() < 120,
                       "last_seen": wk}}
