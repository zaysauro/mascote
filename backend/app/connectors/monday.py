"""monday.com connector (GraphQL API v2). Read capabilities are level 1; item updates are
level 3 and therefore only run after approval. Requires an API token stored encrypted."""
from .base import ConfigField, Connector, ConnectorError, ConnectorResult, Health

API = "https://api.monday.com/v2"


class MondayConnector(Connector):
    kind = "monday"
    label = "monday.com"
    capabilities = {"list_boards": 1, "board_items": 1, "update_item_status": 3}
    capability_docs = {
        "list_boards": ("Lista boards do monday.com", {"type": "object", "properties": {
            "limit": {"type": "integer"}}}),
        "board_items": ("Lista itens de um board (status, responsáveis, colunas)", {
            "type": "object", "properties": {"board_id": {"type": "string"}, "limit": {"type": "integer"}},
            "required": ["board_id"]}),
        "update_item_status": ("Altera o status de um item (nível 3, exige aprovação)", {
            "type": "object", "properties": {"board_id": {"type": "string"}, "item_id": {"type": "string"},
                                             "column_id": {"type": "string"}, "label": {"type": "string"}},
            "required": ["board_id", "item_id", "column_id", "label"]}),
    }
    config_fields = [ConfigField("allowed_boards", "Boards autorizados (IDs)", "string_list",
                                 help="Vazio = todos os boards visíveis ao token")]
    secret_required = True
    secret_label = "API token do monday.com"

    def _gql(self, query: str, variables: dict | None = None) -> dict:
        if not self.secret:
            raise ConnectorError("monday: token não configurado")
        with self.http() as c:
            r = c.post(API, json={"query": query, "variables": variables or {}},
                       headers={"Authorization": self.secret, "API-Version": "2025-04"})
        if r.status_code == 429:
            raise ConnectorError("monday: rate limit")
        r.raise_for_status()
        body = r.json()
        if body.get("errors"):
            raise ConnectorError(f"monday: {body['errors'][0].get('message', 'erro')}")
        return body["data"]

    def health(self) -> Health:
        if not self.secret:
            return Health("unconfigured", "token ausente")
        try:
            self._gql("query { me { id } }")
            return Health("healthy")
        except Exception as e:  # noqa: BLE001
            return Health("down", str(e)[:200])

    def cap_list_boards(self, limit: int = 25) -> ConnectorResult:
        d = self._gql("query ($l:Int){ boards(limit:$l){ id name state } }", {"l": min(limit, 100)})
        return ConnectorResult(d["boards"], source=f"monday.com ({self.name})")

    def cap_board_items(self, board_id: str, limit: int = 50) -> ConnectorResult:
        allowed = self.config.get("allowed_boards")
        if allowed and str(board_id) not in {str(b) for b in allowed}:
            raise ConnectorError("monday: board não autorizado para este tenant")
        q = ("query ($b:[ID!],$l:Int){ boards(ids:$b){ name items_page(limit:$l){ items "
             "{ id name state column_values { id text } } } } }")
        d = self._gql(q, {"b": [board_id], "l": min(limit, 200)})
        board = d["boards"][0] if d["boards"] else {"name": "?", "items_page": {"items": []}}
        return ConnectorResult(board["items_page"]["items"], source=f"monday.com board {board['name']}")

    def cap_update_item_status(self, board_id: str, item_id: str, column_id: str, label: str):
        q = ("mutation ($b:ID!,$i:ID!,$c:String!,$v:JSON!){ change_column_value(board_id:$b,item_id:$i,"
             "column_id:$c,value:$v){ id } }")
        import json
        d = self._gql(q, {"b": board_id, "i": item_id, "c": column_id, "v": json.dumps({"label": label})})
        return ConnectorResult(d, source=f"monday.com item {item_id}")
