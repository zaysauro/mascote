"""Organization memory: versioned, deduplicated documents with access control applied in
the retrieval query itself (not in the prompt)."""
import json
import re

from psycopg import Connection

from app.core.security import content_hash

from .context import Principal

# Visibility predicate shared by listing and search. Params: user_dept, user_id, read_all.
ACL_SQL = """(d.visibility = 'tenant'
   OR (d.visibility = 'department' AND (%(read_all)s OR d.department_id = %(dept)s))
   OR (d.visibility = 'restricted' AND (%(uid)s = ANY(d.allowed_user_ids))))"""


def _acl(p: Principal) -> dict:
    return {"read_all": p.can("memory.read_all"), "dept": p.department_id, "uid": p.user_id}


def list_documents(conn: Connection, p: Principal) -> list[dict]:
    return conn.execute(
        f"""SELECT id, title, department_id, visibility, source, version, updated_at
            FROM documents d WHERE d.is_current AND {ACL_SQL} ORDER BY updated_at DESC LIMIT 200""",
        _acl(p)).fetchall()


def search(conn: Connection, p: Principal, query: str, limit: int = 5) -> list[dict]:
    words = re.findall(r"\w+", query)[:20]
    # Parameters are only ever fed to websearch_to_tsquery, which never raises on user syntax.
    params = {**_acl(p), "q": query, "q_or": " or ".join(words) or "''", "limit": limit}
    return conn.execute(
        f"""WITH q AS (SELECT websearch_to_tsquery('simple', %(q)s) AS tsq)
            SELECT d.id AS document_id, d.title, d.source, d.version, d.updated_at,
                   ts_headline('simple', d.content, q.tsq, 'MaxWords=40,MinWords=15,StartSel=**,StopSel=**') AS snippet,
                   (ts_rank(d.tsv, q.tsq) + similarity(d.title, %(q)s)) AS score
            FROM documents d, q
            WHERE d.is_current AND {ACL_SQL}
              AND (d.tsv @@ q.tsq OR similarity(d.title, %(q)s) > 0.2
                   OR d.tsv @@ websearch_to_tsquery('simple', %(q_or)s))
            ORDER BY score DESC LIMIT %(limit)s""", params).fetchall()


def upsert_document(conn: Connection, p: Principal, *, title: str, content: str, department_id=None,
                    visibility: str = "tenant", source: str = "manual",
                    allowed_user_ids: list | None = None) -> dict:
    """Creates a document, dedups identical content, and versions documents with the same title."""
    h = content_hash(content)
    acl = _acl(p)
    dup = conn.execute(f"SELECT id, version FROM documents d WHERE content_hash=%(h)s AND is_current AND {ACL_SQL}",
                       {**acl, "h": h}).fetchone()
    if dup:
        return {"id": dup["id"], "version": dup["version"], "deduplicated": True}
    prev = conn.execute("SELECT id, version, created_by, visibility, allowed_user_ids FROM documents "
                        "WHERE title=%s AND is_current AND coalesce(department_id::text,'') = "
                        "coalesce(%s::text,'') FOR UPDATE", (title, department_id)).fetchone()
    if prev:
        # Only the author or a memory admin may publish a new version; ACL of the original is kept.
        if prev["created_by"] != p.user_id and not p.can("memory.read_all"):
            raise PermissionError("já existe um documento com este título; apenas o autor ou um "
                                  "administrador pode publicar nova versão")
        visibility = prev["visibility"]
        allowed_user_ids = list(prev["allowed_user_ids"] or [])
        conn.execute("UPDATE documents SET is_current=false, updated_at=now() WHERE id=%s", (prev["id"],))
    row = conn.execute(
        """INSERT INTO documents (tenant_id, title, content, content_hash, department_id, visibility,
                                  allowed_user_ids, source, version, supersedes_id, created_by)
           VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id, version""",
        (p.tenant_id, title, content, h, department_id, visibility, allowed_user_ids or [], source,
         (prev["version"] + 1) if prev else 1, prev["id"] if prev else None, p.user_id)).fetchone()
    return {"id": row["id"], "version": row["version"], "deduplicated": False}


def as_tool_text(rows: list[dict]) -> str:
    return json.dumps([{k: str(v) if k in ("document_id", "updated_at") else v for k, v in r.items()}
                       for r in rows], ensure_ascii=False)
