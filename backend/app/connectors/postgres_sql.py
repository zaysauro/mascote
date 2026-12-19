"""Read-only PostgreSQL connector (e.g. a CRM database). Only predefined named queries run — never
free SQL — inside a READ ONLY transaction with a statement timeout. All capabilities are level 1.
Secret: a PostgreSQL DSN."""
from __future__ import annotations

import re
from datetime import date, datetime, time
from decimal import Decimal
from uuid import UUID

import psycopg
from psycopg.rows import dict_row

from .base import Capability, ConfigField, Connector, ConnectorError, ConnectorResult, Health

TYPES = {"string", "integer", "number", "boolean", "date"}
_SCHEMA_TYPE = {"date": "string"}
_DEFAULT_MAX_ROWS = 200
_HARD_MAX_ROWS = 5000
_WRITE_WORDS = re.compile(r"\b(insert|update|delete|merge|truncate|drop|alter|create|grant|revoke|copy|call|"
                          r"do|vacuum|lock|set|reset)\b", re.IGNORECASE)


# Functions that change session state, reach other servers/files or block the database.
_FORBIDDEN_FUNCS = re.compile(
    r"\b(set_config|dblink\w*|pg_read_\w*|pg_ls_\w*|pg_stat_file|lo_\w+|pg_sleep\w*|pg_terminate_backend|"
    r"pg_cancel_backend|pg_reload_conf|pg_rotate_logfile|pg_advisory\w*|pg_try_advisory\w*|pg_notify|"
    r"nextval|setval|query_to_xml\w*|xmlparse|pg_file_\w+|current_setting|pg_logical_\w+|"
    r"pg_create_\w+|pg_drop_\w+|pg_switch_wal|pg_promote)\s*\(", re.IGNORECASE)


def _strip_comments(sql: str) -> str:
    return re.sub(r"--[^\n]*|/\*.*?\*/", " ", sql, flags=re.DOTALL)


def _check_sql(name: str, sql) -> None:
    if not isinstance(sql, str) or not sql.strip():
        raise ValueError(f"consulta {name}: sql obrigatório")
    s = _strip_comments(sql).strip()
    if s.endswith(";"):
        s = s[:-1].rstrip()
    if not re.match(r"(?is)^(select|with)\b", s):
        raise ValueError(f"consulta {name}: deve começar com SELECT ou WITH")
    if ";" in s:
        raise ValueError(f"consulta {name}: múltiplos comandos não permitidos")
    # Strip string literals before scanning for write keywords.
    # Escape-string literals (E'..'), Unicode-escaped identifiers (U&"..") and backslashes defeat the
    # textual checks below, so they are refused outright in configured queries.
    if re.search(r"(?i)(\bE'|\bU&|\\)", s):
        raise ValueError(f"consulta {name}: sintaxe de escape (E'', U&, \\) não permitida")
    bare = re.sub(r"'(?:[^']|'')*'", "''", s)
    if _WRITE_WORDS.search(bare):
        raise ValueError(f"consulta {name}: somente leitura é permitida")
    # quoted identifiers ("set_config"(...)) are unquoted before the check; dollar quoting is refused
    if _FORBIDDEN_FUNCS.search(bare.replace('"', "")) or "$" in re.sub(r"%\(\w+\)s", "", bare).replace("$1", ""):
        raise ValueError(f"consulta {name}: função não permitida em consultas configuradas")


def _jsonable(v):
    if isinstance(v, (datetime, date, time, Decimal, UUID)):
        return str(v)
    if isinstance(v, (bytes, memoryview)):
        return "<binário>"
    return v


class PostgresSqlConnector(Connector):
    kind = "postgres_sql"
    label = "PostgreSQL (somente leitura)"
    config_fields = [
        ConfigField("queries", "Consultas nomeadas (JSON)", "json", required=True,
                    help='{"nome": {"sql": "SELECT ... %(p)s", "description", "params", "max_rows"}}'),
        ConfigField("statement_timeout_ms", "Timeout por consulta (ms)", "integer", help="Padrão: 5000"),
    ]
    secret_required = True
    secret_label = "DSN PostgreSQL (usuário somente leitura recomendado)"

    @classmethod
    def validate_config(cls, config: dict) -> dict:
        config = super().validate_config(config)
        qs = config.get("queries")
        if not isinstance(qs, dict) or not qs:
            raise ValueError("queries deve ser um objeto com ao menos uma consulta")
        for name, q in qs.items():
            if not isinstance(name, str) or not name.replace("_", "").isalnum():
                raise ValueError(f"nome de consulta inválido: {name}")
            if not isinstance(q, dict):
                raise ValueError(f"consulta {name}: deve ser um objeto")
            _check_sql(name, q.get("sql"))
            params = q.get("params", {})
            if not isinstance(params, dict) or any(
                    not isinstance(s, dict) or s.get("type", "string") not in TYPES for s in params.values()):
                raise ValueError(f"consulta {name}: params inválidos")
            mr = q.get("max_rows", _DEFAULT_MAX_ROWS)
            if not isinstance(mr, int) or isinstance(mr, bool) or not 1 <= mr <= _HARD_MAX_ROWS:
                raise ValueError(f"consulta {name}: max_rows deve ser 1..{_HARD_MAX_ROWS}")
        t = config.get("statement_timeout_ms")
        if t is not None and not 100 <= t <= 60_000:
            raise ValueError("statement_timeout_ms deve ser 100..60000")
        return config

    def _queries(self) -> dict:
        qs = self.config.get("queries")
        return qs if isinstance(qs, dict) else {}

    def list_capabilities(self) -> dict[str, Capability]:
        out = {}
        for name, q in self._queries().items():
            if not isinstance(q, dict):
                continue
            props, req = {}, []
            for p, spec in (q.get("params") or {}).items():
                t = spec.get("type", "string")
                props[p] = {"type": _SCHEMA_TYPE.get(t, t), "description": spec.get("description", "")}
                if t == "date":
                    props[p]["format"] = "date"
                if spec.get("required"):
                    req.append(p)
            schema = {"type": "object", "properties": props, "additionalProperties": False}
            if req:
                schema["required"] = req
            out[name] = Capability(name, 1, q.get("description", ""), schema)
        return out

    def _coerce(self, decl: dict, params: dict) -> dict:
        unknown = set(params) - set(decl)
        if unknown:
            raise ConnectorError(f"postgres: parâmetros não permitidos: {', '.join(sorted(unknown))}")
        out = {}
        for p, spec in decl.items():
            v = params.get(p)
            if v is None:
                if spec.get("required"):
                    raise ConnectorError(f"postgres: parâmetro obrigatório ausente: {p}")
                out[p] = None
                continue
            t = spec.get("type", "string")
            ok = {"string": isinstance(v, str), "boolean": isinstance(v, bool),
                  "integer": isinstance(v, int) and not isinstance(v, bool),
                  "number": isinstance(v, (int, float)) and not isinstance(v, bool),
                  "date": isinstance(v, str)}[t]
            if not ok:
                raise ConnectorError(f"postgres: tipo inválido para {p}")
            if t == "date":
                try:
                    v = date.fromisoformat(v)
                except ValueError as e:
                    raise ConnectorError(f"postgres: data inválida para {p}") from e
            out[p] = v
        return out

    def _connect(self):
        if not self.secret:
            raise ConnectorError("postgres: DSN não configurado")
        pinned = _check_dsn(self.secret)
        try:
            # hostaddr = the addresses that passed the SSRF check (no second DNS lookup; TLS still uses host)
            return psycopg.connect(self.secret, connect_timeout=10, row_factory=dict_row,
                                   application_name="mascote-connector", **pinned)
        except psycopg.Error as e:
            raise ConnectorError("postgres: falha de conexão") from e

    def _timeout_ms(self) -> int:
        t = self.config.get("statement_timeout_ms") or 5000
        return int(t) if isinstance(t, int) and 100 <= t <= 60_000 else 5000

    def invoke(self, capability: str, params: dict) -> ConnectorResult:
        q = self._queries().get(capability)
        if not isinstance(q, dict):
            raise ConnectorError(f"postgres: consulta desconhecida '{capability}'")
        try:
            _check_sql(capability, q.get("sql"))
        except ValueError as e:
            raise ConnectorError(f"postgres: {e}") from e
        args = self._coerce(q.get("params") or {}, params or {})
        max_rows = q.get("max_rows", _DEFAULT_MAX_ROWS)
        if not (isinstance(max_rows, int) and 1 <= max_rows <= _HARD_MAX_ROWS):
            max_rows = _DEFAULT_MAX_ROWS
        sql = _strip_comments(q["sql"]).strip().rstrip(";")
        with self._connect() as conn:
            try:
                with conn.transaction(), conn.cursor() as cur:
                    cur.execute("SET TRANSACTION READ ONLY")
                    cur.execute(f"SET LOCAL statement_timeout = {self._timeout_ms()}")
                    cur.execute(sql, args)
                    rows = cur.fetchmany(max_rows + 1) if cur.description else []
            except psycopg.errors.QueryCanceled as e:
                raise ConnectorError("postgres: consulta excedeu o tempo limite") from e
            except psycopg.errors.ReadOnlySqlTransaction as e:
                raise ConnectorError("postgres: escrita bloqueada (somente leitura)") from e
            except psycopg.Error as e:
                raise ConnectorError(f"postgres: erro na consulta {capability}") from e
        truncated = len(rows) > max_rows
        data = [{k: _jsonable(v) for k, v in r.items()} for r in rows[:max_rows]]
        src = f"PostgreSQL {self.name} · consulta {capability}"
        if truncated:
            src += f" (primeiras {max_rows} linhas)"
        return ConnectorResult(data, source=src)

    def health(self) -> Health:
        if not self.secret:
            return Health("unconfigured", "DSN ausente")
        try:
            with self._connect() as conn:
                conn.execute("SELECT 1")
            return Health("healthy")
        except Exception as e:  # noqa: BLE001
            return Health("down", str(e)[:200])


_FORBIDDEN_DSN_KEYS = {"hostaddr", "service", "servicefile", "passfile", "sslkey", "sslcert", "sslrootcert",
                       "sslcrl", "sslcrldir", "options"}


def _check_dsn(dsn: str) -> dict:
    """SSRF guard for tenant-supplied DSNs: TCP to public hosts only (unless private connectors are
    allowed); no unix sockets, service files or server-side option overrides."""
    from psycopg.conninfo import conninfo_to_dict

    from app.core.config import get_settings

    from .net import check_host
    try:
        info = conninfo_to_dict(dsn)
    except psycopg.Error as e:
        raise ConnectorError("postgres: DSN inválido") from e
    if get_settings().allow_private_connectors:
        return {}
    bad = _FORBIDDEN_DSN_KEYS & set(info)
    if bad:
        raise ConnectorError(f"postgres: parâmetros não permitidos no DSN: {', '.join(sorted(bad))}")
    hosts = [h for h in str(info.get("host") or "").split(",") if h]
    if not hosts:
        raise ConnectorError("postgres: informe um host TCP no DSN")
    if len(hosts) > 1:
        raise ConnectorError("postgres: informe um único host no DSN")
    port = str(info.get("port") or "5432").split(",")[0]
    ips = check_host(hosts[0], int(port) if port.isdigit() else 5432)
    return {"hostaddr": ips[0]} if ips else {}
