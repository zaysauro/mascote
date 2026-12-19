import httpx
import pytest

from app.connectors.base import ConnectorError
from app.connectors.monday import MondayConnector
from app.connectors.whatsapp_evolution import EvolutionWhatsAppConnector
from app.core.audit import redact
from app.services.tasks import TRANSITIONS


def test_monday_reads_with_mock_transport():
    def handler(req: httpx.Request):
        assert req.headers["Authorization"] == "fake-token"
        return httpx.Response(200, json={"data": {"boards": [{"id": "1", "name": "Leads", "state": "active"}]}})
    c = MondayConnector("Monday", {}, "fake-token", transport=httpx.MockTransport(handler))
    r = c.call("list_boards", {})
    assert r.data[0]["name"] == "Leads" and "monday" in r.source


def test_monday_unconfigured_and_board_allowlist():
    assert MondayConnector("m", {}, None).health().status == "unconfigured"
    c = MondayConnector("m", {"allowed_boards": ["1"]}, "t", transport=httpx.MockTransport(lambda r: None))
    with pytest.raises(ConnectorError):
        c.call("board_items", {"board_id": "999"})


def test_whatsapp_dry_run_never_calls_network():
    def boom(req):
        raise AssertionError("network called")
    c = EvolutionWhatsAppConnector("wa", {"base_url": "http://x", "instance": "i"}, "k",
                                   transport=httpx.MockTransport(boom))
    r = c.call("send_text", {"number": "+55 11 99999-0000", "text": "oi"})
    assert r.data["dry_run"] and r.data["sent"] is False
    assert c.capabilities["send_text"] == 3


def test_redaction():
    assert redact({"password": "x", "nested": {"api_key": "y", "ok": 1}}) == {"password": "***",
                                                                            "nested": {"api_key": "***", "ok": 1}}


def test_task_state_machine_terminal_states():
    assert TRANSITIONS["completed"] == set() and TRANSITIONS["cancelled"] == set()
    # approval re-queues the task for the worker; it never executes inline
    assert TRANSITIONS["waiting_approval"] == {"pending", "cancelled"}
