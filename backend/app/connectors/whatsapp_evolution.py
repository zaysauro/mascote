"""WhatsApp via Evolution API. Sending is a level-3 capability (external message) and only
runs after approval. `dry_run` (default true) records the message without sending."""
import httpx

from .base import ConfigField, Connector, ConnectorError, ConnectorResult, Health
from .net import check_url


class EvolutionWhatsAppConnector(Connector):
    kind = "whatsapp_evolution"
    label = "WhatsApp (Evolution API)"
    capabilities = {"send_text": 3}
    capability_docs = {"send_text": ("Envia mensagem de texto por WhatsApp (nível 3, exige aprovação)", {
        "type": "object", "properties": {"number": {"type": "string"}, "text": {"type": "string"}},
        "required": ["number", "text"]})}
    config_fields = [ConfigField("base_url", "URL da Evolution API", "url", True),
                     ConfigField("instance", "Instância", "string", True),
                     ConfigField("dry_run", "Modo simulação (não envia)", "boolean", help="Padrão: ligado")]
    secret_required = True
    secret_label = "API key da Evolution"

    @property
    def dry_run(self) -> bool:
        return self.config.get("dry_run", True)

    def health(self) -> Health:
        if not (self.config.get("base_url") and self.config.get("instance")):
            return Health("unconfigured", "base_url/instance ausentes")
        if self.dry_run:
            return Health("degraded", "modo dry_run: mensagens não são enviadas")
        try:
            check_url(self.config["base_url"])
            with self.http(10) as c:
                r = c.get(f"{self.config['base_url'].rstrip('/')}/instance/connectionState/"
                          f"{self.config['instance']}", headers={"apikey": self.secret or ""})
            return Health("healthy" if r.status_code == 200 else "down",
                          None if r.status_code == 200 else f"HTTP {r.status_code}")
        except (httpx.HTTPError, ConnectorError) as e:
            return Health("down", str(e)[:200])

    def cap_send_text(self, number: str, text: str) -> ConnectorResult:
        digits = "".join(ch for ch in number if ch.isdigit())
        if not 10 <= len(digits) <= 15:
            raise ConnectorError("whatsapp: número inválido")
        if self.dry_run:
            return ConnectorResult({"sent": False, "dry_run": True, "to": digits[-4:].rjust(len(digits), "*")},
                                   source=f"Evolution API ({self.name}) — dry run")
        check_url(self.config["base_url"])
        with self.http() as c:
            r = c.post(f"{self.config['base_url'].rstrip('/')}/message/sendText/{self.config['instance']}",
                       json={"number": digits, "text": text}, headers={"apikey": self.secret or ""})
        if r.status_code >= 400:
            raise ConnectorError(f"whatsapp: HTTP {r.status_code}")
        return ConnectorResult({"sent": True, "id": r.json().get("key", {}).get("id")},
                               source=f"Evolution API ({self.name})")
