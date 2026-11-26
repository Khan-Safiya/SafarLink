"""The Meta WhatsApp webhook must only act on requests Meta signed (X-Hub-Signature-256)."""
import hashlib
import hmac
import json

import pytest
from fastapi.testclient import TestClient

import bot
import main
from planner.state import TripRequest

SECRET = "app-secret-for-tests"


def payload(sender="919876543210", text="Shivajinagar to Swargate"):
    return {"entry": [{"changes": [{"value": {"messages": [{"from": sender, "text": {"body": text}}]}}]}]}


def signed(body: bytes, secret=SECRET) -> dict:
    sig = hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    return {"X-Hub-Signature-256": f"sha256={sig}", "Content-Type": "application/json"}


@pytest.fixture
def calls(monkeypatch):
    sent, planned = [], []
    monkeypatch.setenv("WHATSAPP_APP_SECRET", SECRET)
    monkeypatch.setenv("WHATSAPP_VERIFY_TOKEN", "my-verify-token")
    monkeypatch.setattr(bot, "_send_message", lambda to, text: sent.append((to, text)))

    state = {"status": "ok", "request": TripRequest(intent="trip", origin="Shivajinagar", destination="Swargate"),
             "trace": []}
    monkeypatch.setattr(bot, "plan_trip", lambda q: planned.append(q) or state)
    monkeypatch.setattr(bot, "sender_limiter", bot.SenderLimiter(per_minute=5))
    return {"sent": sent, "planned": planned, "state": state}


@pytest.fixture
def client():
    return TestClient(main.app)


def test_unsigned_post_is_rejected_and_does_nothing(client, calls):
    res = client.post("/whatsapp", json=payload())
    assert res.status_code == 401
    assert calls["planned"] == [] and calls["sent"] == []


def test_wrong_signature_is_rejected(client, calls):
    body = json.dumps(payload()).encode()
    res = client.post("/whatsapp", content=body, headers=signed(body, secret="not-the-secret"))
    assert res.status_code == 401
    assert calls["planned"] == []


def test_signed_post_plans_and_replies(client, calls):
    body = json.dumps(payload()).encode()
    res = client.post("/whatsapp", content=body, headers=signed(body))
    assert res.status_code == 200
    assert calls["planned"] == ["Shivajinagar to Swargate"]
    assert calls["sent"] and all(to == "919876543210" for to, _ in calls["sent"])


def test_rejects_everything_when_app_secret_is_unset(client, calls, monkeypatch):
    monkeypatch.delenv("WHATSAPP_APP_SECRET")
    body = json.dumps(payload()).encode()
    res = client.post("/whatsapp", content=body, headers=signed(body))
    assert res.status_code == 401
    assert calls["planned"] == []


def test_each_sender_is_rate_limited(client, calls):
    for _ in range(7):
        body = json.dumps(payload()).encode()
        client.post("/whatsapp", content=body, headers=signed(body))
    assert len(calls["planned"]) == 5


def test_verify_handshake_needs_the_configured_token(client, calls):
    def handshake(token):
        params = {"hub.mode": "subscribe", "hub.verify_token": token, "hub.challenge": "42"}
        return client.get("/whatsapp", params=params)

    ok = handshake("my-verify-token")
    assert ok.status_code == 200 and ok.text == "42"
    old_default = handshake("route_bot_verify")
    assert old_default.status_code == 403


def test_verify_handshake_fails_closed_without_a_token(client, calls, monkeypatch):
    monkeypatch.delenv("WHATSAPP_VERIFY_TOKEN")
    res = client.get("/whatsapp", params={"hub.mode": "subscribe", "hub.verify_token": "", "hub.challenge": "42"})
    assert res.status_code == 403


def test_a_clarify_question_is_sent_instead_of_an_empty_route(client, calls):
    question = "Which 'Station' do you mean: Pune Station or Shivajinagar?"
    calls["state"].update({"status": "clarify", "clarify": question})
    body = json.dumps(payload(text="Station to Swargate")).encode()
    client.post("/whatsapp", content=body, headers=signed(body))
    assert calls["sent"][-1] == ("919876543210", question)


def test_a_refusal_or_places_answer_is_sent_as_text(client, calls):
    calls["state"].update({"status": "refused", "answer": "I can help with travel in Pune."})
    body = json.dumps(payload(text="tell me a joke")).encode()
    client.post("/whatsapp", content=body, headers=signed(body))
    assert calls["sent"][-1][1] == "I can help with travel in Pune."
