"""Periodic re-verification of custom domains (runs in the worker). A verified domain whose TXT record
disappears for `domain_max_check_failures` consecutive checks loses its verification, so a company that
lost control of a domain cannot keep it (or keep serving its login page on it)."""
from __future__ import annotations

import logging

from app.core.audit import audit
from app.core.config import get_settings
from app.core.db import tenant_tx
from app.core.dns_txt import DNSError, lookup_txt

log = logging.getLogger("mascote.domains")


def recheck_due(limit: int = 20, lookup=lookup_txt) -> dict:
    s = get_settings()
    with tenant_tx(None) as conn:
        due = conn.execute("SELECT * FROM mascote_domains_due(%s,%s)", (s.domain_recheck_hours, limit)).fetchall()
    out = {"domains_ok": 0, "domains_failed": 0, "domains_unverified": 0}
    for row in due:
        tid = row["tenant_id"]
        with tenant_tx(tid) as conn:
            d = conn.execute("SELECT * FROM tenant_domains WHERE id=%s AND verified_at IS NOT NULL "
                             "AND removed_at IS NULL", (row["domain_id"],)).fetchone()
        if not d:
            continue
        try:
            ok = d["txt_value"] in lookup(f"_mascote-verify.{d['domain']}")
            err = None if ok else "registro TXT não encontrado na reverificação"
        except DNSError as e:
            ok, err = False, f"falha de DNS na reverificação: {str(e)[:150]}"
        with tenant_tx(tid) as conn:
            if ok:
                conn.execute("UPDATE tenant_domains SET last_check_at=now(), last_error=NULL, check_failures=0 "
                             "WHERE id=%s", (d["id"],))
                out["domains_ok"] += 1
                continue
            fails = conn.execute("UPDATE tenant_domains SET last_check_at=now(), last_error=%s, "
                                 "check_failures=check_failures+1 WHERE id=%s RETURNING check_failures",
                                 (err, d["id"])).fetchone()["check_failures"]
            out["domains_failed"] += 1
            if fails >= s.domain_max_check_failures:
                conn.execute("UPDATE tenant_domains SET verified_at=NULL, last_error=%s WHERE id=%s",
                             (f"verificação perdida após {fails} checagens sem o registro TXT", d["id"]))
                audit(conn, tid, "domain.unverified", actor_type="system", resource=f"domain:{d['id']}",
                      details={"domain": d["domain"], "failures": fails})
                out["domains_unverified"] += 1
                log.warning("domain %s lost verification (tenant %s)", d["domain"], tid)
    return out
