"""Demo business-data connector. Serves a FICTITIOUS dataset stored in the integration config,
always labeled as such. Used to validate the product without touching real systems."""
from .base import ConfigField, Connector, ConnectorResult, Health


class DemoBusinessConnector(Connector):
    kind = "demo_business"
    label = "Dados de demonstração (fictícios)"
    capabilities = {"metrics": 1}
    capability_docs = {"metrics": ("Indicadores de negócio FICTÍCIOS de demonstração", {
        "type": "object", "properties": {"department": {"type": "string"}}})}
    config_fields = [ConfigField("dataset", "Dataset fictício", "json", True)]

    def health(self) -> Health:
        ok = isinstance(self.config.get("dataset"), dict)
        return Health("healthy" if ok else "unconfigured", None if ok else "dataset ausente")

    def cap_metrics(self, department: str | None = None) -> ConnectorResult:
        ds = self.config.get("dataset", {})
        metrics = ds.get("metrics", {})
        if department:
            metrics = {k: v for k, v in metrics.items() if k.lower() == department.lower()}
        return ConnectorResult(data=metrics, source=f"{self.name} (dados fictícios de demonstração)",
                               period=ds.get("period"), is_fictitious=True)
