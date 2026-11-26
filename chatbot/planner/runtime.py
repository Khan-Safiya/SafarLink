"""Real implementations of the planner's ports. Tests never import this module's network paths."""
from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Any, Callable

from pydantic import BaseModel

from planner.cache import MemoryDirectionsCache, RedisDirectionsCache
from planner.ports import LLM, DirectionsCache, LatLng, MapsClient, WeatherSource


class GoogleMaps:
    """`MapsClient` over the googlemaps SDK. Directions always gets coordinates, never raw place names."""

    def __init__(self, client: Any):
        self._c = client

    def places(self, query: str, location: LatLng, radius: int) -> dict:
        return self._c.places(query, location=location, radius=radius)

    def directions(self, origin: LatLng, destination: LatLng, *, mode: str, transit_mode: str | None = None,
                   alternatives: bool = True) -> list[dict]:
        kwargs: dict[str, Any] = {"mode": mode, "alternatives": alternatives}
        if transit_mode:
            kwargs["transit_mode"] = transit_mode
        return self._c.directions(origin, destination, **kwargs)


class GroqLLM:
    """`LLM` over langchain-groq with JSON-schema structured output (see agents/llm.py)."""

    def __init__(self, temperature: float = 0):
        from agents.llm import get_llm

        # Parsing and two-sentence explanations need little reasoning; "low" cuts latency (override via env).
        effort = os.getenv("PLANNER_REASONING_EFFORT", "low")
        self._llm = get_llm(temperature=temperature, reasoning_effort=effort)

    def structured(self, schema: type[BaseModel], prompt: str) -> BaseModel:
        from agents.llm import structured
        from planner.observability import langfuse_callbacks

        callbacks = langfuse_callbacks()
        config = {"callbacks": callbacks, "run_name": f"planner.{schema.__name__}"} if callbacks else None
        return structured(self._llm, schema).invoke(prompt, config=config)


class OpenMeteo:
    """`WeatherSource` over Open-Meteo at the trip's origin (safe dry default on any error)."""

    def at(self, lat: float, lng: float) -> dict:
        from agents.weather import get_weather

        return get_weather(lat, lng).model_dump()


def react_places_agent() -> Callable[[str], str]:
    """The Maps-tools ReAct agent for places questions (built lazily: it creates an LLM client)."""
    from langgraph.prebuilt import create_react_agent

    from agents.llm import get_llm
    from agents.tools import ALL_TOOLS

    agent = create_react_agent(
        model=get_llm(temperature=0),
        tools=ALL_TOOLS,
        prompt="You answer questions about places in and around Pune using the Maps tools. Be concise.",
    )

    def answer(query: str) -> str:
        result = agent.invoke({"messages": [{"role": "user", "content": query}]})
        return result["messages"][-1].content

    return answer


def cache_from_env() -> DirectionsCache:
    url = os.getenv("REDIS_URL")
    if not url:
        return MemoryDirectionsCache()
    import redis

    return RedisDirectionsCache(redis.Redis.from_url(url, socket_timeout=2))


@dataclass
class Ports:
    maps: MapsClient
    llm: LLM
    weather: WeatherSource
    cache: DirectionsCache
    # Answers "places" questions (nearest ATM, opening hours) with the Maps tools ReAct agent.
    places_agent: Callable[[str], str]


_ports: Ports | None = None


def default_ports() -> Ports:
    """Built once per process from env (GOOGLE_MAPS_API_KEY, GROQ_API_KEY, optional REDIS_URL)."""
    global _ports
    if _ports is None:
        import googlemaps

        _ports = Ports(
            maps=GoogleMaps(googlemaps.Client(key=os.environ["GOOGLE_MAPS_API_KEY"])),
            llm=GroqLLM(),
            weather=OpenMeteo(),
            cache=cache_from_env(),
            places_agent=react_places_agent(),
        )
    return _ports
