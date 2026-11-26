import hashlib
import hmac
import json
import os
import time
from collections import defaultdict, deque

import requests
from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import PlainTextResponse

from planner.adapters import to_routes
from planner.graph import plan
from planner.legacy_models import RouteAgentOutput
from planner.runtime import default_ports
from planner.state import PlannerState


def plan_trip(query: str) -> PlannerState:
    """One planner run for the Meta webhook (tests replace this)."""
    return plan(query, default_ports())


def reply_for(query: str) -> str:
    """What to send back: the routes, or the planner's question, refusal or places answer."""
    state = plan_trip(query)
    if state.get("status") != "ok":
        return state.get("clarify") or state.get("answer") or "Sorry, I couldn't plan that trip. Try another place."
    return _format_routes(RouteAgentOutput.model_validate(to_routes(state)))

router = APIRouter(tags=["whatsapp"])

WHATSAPP_TOKEN     = os.getenv("WHATSAPP_TOKEN")
PHONE_NUMBER_ID    = os.getenv("WHATSAPP_PHONE_NUMBER_ID")
API_URL            = f"https://graph.facebook.com/v19.0/{PHONE_NUMBER_ID}/messages"

HELP_TEXT = (
    "👋 *Route Navigator Bot*\n\n"
    "Send any travel query and I'll find routes across all transit modes.\n\n"
    "*Examples:*\n"
    "  • Mumbai to Pune by bus\n"
    "  • Directions from Delhi to Agra\n"
    "  • How do I get from Bangalore to Chennai by train?\n\n"
    "Type *help* to see this message again."
)


def _send_message(to: str, text: str) -> None:
    requests.post(
        API_URL,
        headers={"Authorization": f"Bearer {WHATSAPP_TOKEN}", "Content-Type": "application/json"},
        json={
            "messaging_product": "whatsapp",
            "to": to,
            "type": "text",
            "text": {"body": text[:4096]},
        },
        timeout=10,
    )


# Public alias so main.py can import this for ticket delivery
def send_whatsapp_message(to: str, text: str) -> None:
    """Send a WhatsApp message. No-ops gracefully if token is not configured."""
    if not WHATSAPP_TOKEN or not PHONE_NUMBER_ID:
        return
    _send_message(to, text)


def _format_routes(output: RouteAgentOutput) -> str:
    lines = [f"📍 *{output.origin}* → *{output.destination}*\n"]
    for group in output.transit_options:
        if not group.available or not group.routes:
            lines.append(f"❌ *{group.mode}*: No service available\n")
            continue
        route = group.routes[0]
        lines.append(f"*{group.mode}* — {route.total_distance} · {route.total_duration}")
        for step in route.steps[:5]:
            icon = "🚶" if step.travel_mode == "WALKING" else "🚌"
            lines.append(f"  {icon} {step.step_number}. {step.instruction[:70]}")
            if step.transit_info:
                ti = step.transit_info
                lines.append(f"     _{ti.line_name}_: {ti.departure_stop} → {ti.arrival_stop} ({ti.num_stops} stops)")
        if len(route.steps) > 5:
            lines.append(f"  (...{len(route.steps) - 5} more steps)")
        lines.append("")
    return "\n".join(lines)


class SenderLimiter:
    """At most `per_minute` processed messages per WhatsApp sender in any 60 s window (in memory)."""

    def __init__(self, per_minute: int = 10, clock=time.monotonic):
        self.per_minute = per_minute
        self.clock = clock
        self.hits: dict[str, deque] = defaultdict(deque)

    def hit(self, sender: str) -> bool:
        now = self.clock()
        q = self.hits[sender]
        while q and now - q[0] >= 60:
            q.popleft()
        if len(q) >= self.per_minute:
            return False
        q.append(now)
        return True


sender_limiter = SenderLimiter()


def _valid_signature(raw: bytes, header: str | None) -> bool:
    """Meta signs every webhook POST with HMAC-SHA256 of the raw body using the app secret."""
    secret = os.getenv("WHATSAPP_APP_SECRET", "")
    if not secret or not header or not header.startswith("sha256="):
        return False
    expected = hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, header.removeprefix("sha256="))


@router.get("/whatsapp", response_class=PlainTextResponse)
async def whatsapp_verify(request: Request):
    params = request.query_params
    token = os.getenv("WHATSAPP_VERIFY_TOKEN", "")
    given = params.get("hub.verify_token", "")
    if token and hmac.compare_digest(given, token) and params.get("hub.mode") == "subscribe":
        return PlainTextResponse(params.get("hub.challenge", ""))
    return PlainTextResponse("Forbidden", status_code=403)


@router.post("/whatsapp")
async def whatsapp_webhook(request: Request):
    raw = await request.body()
    if not _valid_signature(raw, request.headers.get("X-Hub-Signature-256")):
        raise HTTPException(status_code=401, detail="Unauthenticated")
    body = json.loads(raw or b"{}")
    from_ = None
    try:
        entry    = body["entry"][0]
        change   = entry["changes"][0]["value"]
        messages = change.get("messages")
        if not messages:
            return {"status": "no_message"}
        msg  = messages[0]
        from_ = msg["from"]
        text  = msg.get("text", {}).get("body", "").strip()
        if not text:
            return {"status": "non_text"}
        if not sender_limiter.hit(from_):
            # 200 so Meta doesn't retry; the sender simply gets no reply until the window passes.
            return {"status": "rate_limited"}
        if text.lower() in ("hi", "hello", "help", "start", "/start"):
            _send_message(from_, HELP_TEXT)
            return {"status": "help_sent"}
        _send_message(from_, "🔄 Finding routes for you, please wait a moment...")
        # The planner makes network calls for several seconds: keep it off the event loop.
        _send_message(from_, await run_in_threadpool(reply_for, text))
    except Exception as e:
        if from_:
            send_whatsapp_message(from_, "❌ Sorry, something went wrong finding routes. Please try again.")
        print(f"[whatsapp] webhook error: {e}")
    return {"status": "ok"}
