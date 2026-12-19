"""Google Workspace connector (Calendar, Drive, Sheets) — read-only, level 1.
Secret: JSON {"client_id","client_secret","refresh_token"}; an access token is obtained via the
OAuth refresh-token grant and cached on the instance until shortly before it expires."""
from __future__ import annotations

import json
import time
from datetime import UTC, datetime, timedelta
from urllib.parse import quote

import httpx

from .base import ConfigField, Connector, ConnectorError, ConnectorResult, Health
from .net import check_url

TOKEN_URL = "https://oauth2.googleapis.com/token"
CAL = "https://www.googleapis.com/calendar/v3"
DRIVE = "https://www.googleapis.com/drive/v3"
SHEETS = "https://sheets.googleapis.com/v4"
TIMEOUT = 20


class GoogleWorkspaceConnector(Connector):
    kind = "google_workspace"
    label = "Google Workspace"
    capabilities = {"calendar_events": 1, "drive_search": 1, "sheets_read": 1}
    capability_docs = {
        "calendar_events": ("Próximos eventos de uma agenda do Google Calendar", {
            "type": "object", "properties": {"calendar_id": {"type": "string"},
                                             "days_ahead": {"type": "integer"},
                                             "max_results": {"type": "integer"}}}),
        "drive_search": ("Busca arquivos no Google Drive por nome", {
            "type": "object", "properties": {"query": {"type": "string"}, "max_results": {"type": "integer"}},
            "required": ["query"]}),
        "sheets_read": ("Lê um intervalo de uma planilha do Google Sheets", {
            "type": "object",
            "properties": {"spreadsheet_id": {"type": "string"}, "range": {"type": "string"}},
            "required": ["spreadsheet_id", "range"]}),
    }
    config_fields = [
        ConfigField("allowed_calendars", "Agendas autorizadas (IDs)", "string_list",
                    help="Vazio = todas as agendas visíveis à conta"),
        ConfigField("allowed_spreadsheets", "Planilhas autorizadas (IDs)", "string_list",
                    help="Vazio = todas as planilhas visíveis à conta"),
    ]
    secret_required = True
    secret_label = 'JSON OAuth {"client_id","client_secret","refresh_token"}'

    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self._token: str | None = None
        self._token_exp: float = 0.0

    # ---- auth ----
    def _creds(self) -> dict:
        if not self.secret:
            raise ConnectorError("google: credencial não configurada")
        try:
            c = json.loads(self.secret)
        except (ValueError, TypeError) as e:
            raise ConnectorError("google: credencial inválida (JSON esperado)") from e
        keys = ("client_id", "client_secret", "refresh_token")
        if not isinstance(c, dict) or not all(c.get(k) for k in keys):
            raise ConnectorError("google: credencial incompleta")
        return c

    def _access_token(self) -> str:
        if self._token and time.time() < self._token_exp:
            return self._token
        c = self._creds()
        check_url(TOKEN_URL)
        try:
            with self.http(TIMEOUT) as h:
                r = h.post(TOKEN_URL, data={"grant_type": "refresh_token", "client_id": c["client_id"],
                                            "client_secret": c["client_secret"],
                                            "refresh_token": c["refresh_token"]})
        except httpx.HTTPError as e:
            raise ConnectorError("google: falha ao obter token") from e
        if r.status_code != 200:
            raise ConnectorError(f"google: renovação de token recusada ({r.status_code})")
        body = r.json()
        if not body.get("access_token"):
            raise ConnectorError("google: resposta de token sem access_token")
        self._token = body["access_token"]
        self._token_exp = time.time() + max(int(body.get("expires_in", 3600)) - 60, 0)
        return self._token

    def _get(self, url: str, params: dict | None = None) -> dict:
        check_url(url)
        try:
            with self.http(TIMEOUT) as h:
                r = h.get(url, params=params, headers={"Authorization": f"Bearer {self._access_token()}"})
        except httpx.HTTPError as e:
            raise ConnectorError("google: falha de comunicação") from e
        if r.status_code == 401:
            self._token = None
            raise ConnectorError("google: acesso não autorizado")
        if r.status_code == 403:
            raise ConnectorError("google: acesso negado ao recurso")
        if r.status_code == 404:
            raise ConnectorError("google: recurso não encontrado")
        if r.status_code >= 400:
            raise ConnectorError(f"google: erro {r.status_code}")
        return r.json()

    def _allowed(self, key: str, value: str, what: str) -> None:
        allowed = self.config.get(key)
        if allowed and value not in allowed:
            raise ConnectorError(f"google: {what} não autorizada para este tenant")

    def health(self) -> Health:
        if not self.secret:
            return Health("unconfigured", "credencial ausente")
        try:
            self._token = None
            self._access_token()
            return Health("healthy")
        except Exception as e:  # noqa: BLE001
            return Health("down", str(e)[:200])

    # ---- capabilities ----
    def cap_calendar_events(self, calendar_id: str = "primary", days_ahead: int = 7,
                            max_results: int = 20) -> ConnectorResult:
        self._allowed("allowed_calendars", calendar_id, "agenda")
        now = datetime.now(UTC)
        end = now + timedelta(days=max(1, min(int(days_ahead), 90)))
        d = self._get(f"{CAL}/calendars/{quote(calendar_id, safe='')}/events", {
            "timeMin": now.isoformat(), "timeMax": end.isoformat(), "singleEvents": "true",
            "orderBy": "startTime", "maxResults": max(1, min(int(max_results), 100))})
        events = [{"summary": e.get("summary", "(sem título)"),
                   "start": (e.get("start") or {}).get("dateTime") or (e.get("start") or {}).get("date"),
                   "end": (e.get("end") or {}).get("dateTime") or (e.get("end") or {}).get("date"),
                   "attendees": len(e.get("attendees") or [])} for e in d.get("items", [])]
        return ConnectorResult(events, source=f"Google Calendar {calendar_id}",
                               period=f"{now.date()} a {end.date()}")

    def cap_drive_search(self, query: str, max_results: int = 10) -> ConnectorResult:
        q = str(query).replace("\\", "\\\\").replace("'", "\\'")
        d = self._get(f"{DRIVE}/files", {
            "q": f"name contains '{q}' and trashed = false", "pageSize": max(1, min(int(max_results), 100)),
            "fields": "files(id,name,mimeType,modifiedTime,webViewLink)"})
        return ConnectorResult(d.get("files", []), source=f"Google Drive (busca: {query})")

    def cap_sheets_read(self, spreadsheet_id: str, range: str) -> ConnectorResult:
        self._allowed("allowed_spreadsheets", spreadsheet_id, "planilha")
        sid, rng = quote(spreadsheet_id, safe=""), quote(range, safe="")
        d = self._get(f"{SHEETS}/spreadsheets/{sid}/values/{rng}")
        return ConnectorResult(d.get("values", []),
                               source=f"Google Sheets {spreadsheet_id} {d.get('range', range)}")
