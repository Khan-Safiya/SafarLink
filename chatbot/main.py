import json
import logging
import os
import re
from dotenv import load_dotenv

load_dotenv()

_REQUIRED_ENV = ("GOOGLE_MAPS_API_KEY", "GROQ_API_KEY")
_missing = [k for k in _REQUIRED_ENV if not os.getenv(k)]
if _missing:
    raise RuntimeError(
        f"Missing required environment variables: {', '.join(_missing)}. "
        "Copy chatbot/.env.example to chatbot/.env and fill them in."
    )

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from fastapi.responses import FileResponse, HTMLResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from fastapi.concurrency import run_in_threadpool

from planner.adapters import to_agent_root, to_buddy, to_fares, to_plan_response, to_routes
from planner.api_models import PlanResponse
from planner.graph import plan, stream_plan
from planner import observability
from planner.observability import record as record_plan
from planner.legacy_models import FareComparisonOutput, RouteAgentOutput
from planner.runtime import default_ports
from planner.state import PlannerState
from agents.app_assistant import run_app_assistant
from agents.booking_agent import run_booking_agent, BookingRequest, format_whatsapp_ticket
from agents.weather import get_pune_weather
from exports.template import generate_pdf
from bot import router as whatsapp_router, send_whatsapp_message
from auth import current_caller

def warn_if_demo_mode() -> None:
    """Hosted-demo reminder: guests are only recognised if the Clerk session token carries the `guest` claim."""
    if os.getenv("DEMO_MODE", "").strip().lower() == "true":
        logging.getLogger("safarlink.auth").warning(
            "DEMO_MODE is on: guests are limited only if the Clerk session token carries the 'guest' claim "
            "(docs/DEPLOYMENT.md)."
        )


warn_if_demo_mode()

app = FastAPI(title="Maps Buddy API")

# Meta webhook: authenticated by its own verify token, not by current_caller.
app.include_router(whatsapp_router)

# Everything on `api` needs a Clerk session JWT or the internal service token, and is rate limited.
api = APIRouter(dependencies=[Depends(current_caller)])


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    # Upstream failures (Groq / Google Maps) shouldn't leak as bare-text 500s.
    # HTTPException (400/401/429) never reaches here: Starlette's ExceptionMiddleware handles it first.
    return JSONResponse(status_code=502, content={"detail": f"Upstream service error: {type(exc).__name__}"})

CORS_ORIGINS = [o.strip() for o in os.getenv("CORS_ORIGINS", "http://localhost:5173").split(",") if o.strip()]

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Service-Token"],
)

BASE_DIR   = os.path.dirname(__file__)
EXPORT_DIR = os.path.join(BASE_DIR, "exports", "output")
os.makedirs(EXPORT_DIR, exist_ok=True)


class RouteQuery(BaseModel):
    query: str


def run_plan(query: str) -> PlannerState:
    """One planner run (parse once, resolve in Pune, route, rank, explain). Tests replace this."""
    return plan(query, default_ports())


async def _plan(body: "RouteQuery") -> PlannerState:
    if not body.query.strip():
        raise HTTPException(status_code=400, detail="Query must not be empty.")
    try:
        state = await run_in_threadpool(run_plan, body.query)
    except Exception as exc:
        record_plan(exc)
        raise
    record_plan(state)
    return state


def stream_run(query: str):
    """The planner run as a stream of (event, data) pairs. Tests replace this."""
    return stream_plan(query, default_ports())


@api.post("/v2/plan", response_model=PlanResponse)
async def plan_v2(body: RouteQuery):
    """The planner's own response: ranked options, grounded explanation, clarify question or answer, trace."""
    return to_plan_response(body.query, await _plan(body))


@api.post("/v2/plan/stream", responses={200: {"content": {"text/event-stream": {}},
                                              "description": "progress events, then one result or error"}})
async def plan_v2_stream(body: RouteQuery, request: Request):
    """Server-Sent Events: `progress` per finished node, then one `result` (a PlanResponse plus `legacy`, the
    /agent body) or one `error`. Stops early if the client disconnects."""
    if not body.query.strip():
        raise HTTPException(status_code=400, detail="Query must not be empty.")
    events = stream_run(body.query)
    done = object()

    async def sse():
        try:
            while True:
                item = await run_in_threadpool(next, events, done)
                if item is done or await request.is_disconnected():
                    break
                kind, data = item
                if kind == "error":
                    # The exception type is for our metrics only; the browser gets the same detail as a 502.
                    observability.record_error(data.pop("type", "Unknown"))
                elif kind == "result":
                    try:
                        data = to_plan_response(body.query, data, with_legacy=True).model_dump(mode="json")
                    except Exception as exc:  # headers are already sent: end with one error event, not a drop
                        logging.getLogger("safarlink.planner").exception("Planner stream result failed")
                        observability.record_error(type(exc).__name__)
                        kind, data = "error", {"detail": f"Upstream service error: {type(exc).__name__}"}
                    else:
                        record_plan(item[1])
                payload = json.dumps(data, ensure_ascii=False)
                yield f"event: {kind}\ndata: {payload}\n\n"
                if kind == "error":
                    break
        finally:
            close = getattr(events, "close", None)
            if close:
                close()

    return StreamingResponse(sse(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@api.post("/route", response_model=RouteAgentOutput)
async def query_route(body: RouteQuery):
    return to_routes(await _plan(body))


@api.post("/route/export")
async def export_route_pdf(body: RouteQuery):
    route_output = RouteAgentOutput.model_validate(to_routes(await _plan(body)))
    slug = re.sub(r"[^a-z0-9]+", "_", body.query.lower()).strip("_")[:60] or "route"
    filename = slug + ".pdf"
    filepath = os.path.join(EXPORT_DIR, filename)
    generate_pdf(route_output, filepath)
    return FileResponse(filepath, media_type="application/pdf", filename=filename)


@api.post("/fare", response_model=FareComparisonOutput)
async def compare_fares(body: RouteQuery):
    return to_fares(await _plan(body))


@api.post("/buddy")
async def maps_buddy(body: RouteQuery):
    return to_buddy(await _plan(body))


@api.post("/agent")
async def full_analysis(body: RouteQuery):
    """Legacy combined shape (routes + fares + buddy), now from one planner run instead of three agents."""
    return to_agent_root(body.query, await _plan(body))


@api.post("/app-assistant")
async def app_assistant(body: RouteQuery):
    """Answer SafarLink app or travel questions. Politely refuses off-topic queries."""
    if not body.query.strip():
        raise HTTPException(status_code=400, detail="Query must not be empty.")
    # One blocking Groq call: keep it off the event loop so streams and other requests keep flowing.
    return await run_in_threadpool(run_app_assistant, body.query)


@api.post("/book")
async def book_journey(body: BookingRequest):
    """
    Mock-book a multi-modal transit journey.
    Returns a confirmed e-ticket with PNR and payment details.
    If the passenger's phone number is provided, the ticket is also sent via WhatsApp.
    """
    result = run_booking_agent(body)
    # Send WhatsApp ticket if phone number is available
    if body.phone:
        ticket_text = format_whatsapp_ticket(result)
        try:
            send_whatsapp_message(body.phone, ticket_text)
        except Exception:
            pass  # WhatsApp delivery is best-effort
    return result


@api.get("/weather")
async def current_weather():
    """Get current Pune weather data for monsoon-adaptive routing."""
    return get_pune_weather()


app.include_router(api)


@app.get("/metrics", include_in_schema=False)
async def metrics_endpoint():
    """Prometheus metrics for the planner (no auth, no personal data: labels are status, node and error type)."""
    return Response(observability.metrics.exposition(), media_type="text/plain; version=0.0.4")


@app.get("/health")
async def health_check():
    return {"status": "healthy"}


# Static dev page; its own /route calls still need credentials.
@app.get("/", response_class=HTMLResponse)
async def index():
    with open(os.path.join(BASE_DIR, "frontend", "index.html"), encoding="utf-8") as f:
        return f.read()


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)