"""Single place to configure the LLM used by every agent.

Groq retires models periodically (llama-3.3-70b-versatile was removed), so the
model is configurable via GROQ_MODEL instead of being hardcoded per agent.
"""
import os

from dotenv import load_dotenv
from langchain_groq import ChatGroq

load_dotenv()

DEFAULT_MODEL = "openai/gpt-oss-120b"


def get_llm(temperature: float = 0, reasoning_effort: str | None = None) -> ChatGroq:
    """`reasoning_effort` ("low" / "medium" / "high") applies to reasoning models such as gpt-oss."""
    kwargs = {"reasoning_effort": reasoning_effort} if reasoning_effort else {}
    return ChatGroq(
        model=os.getenv("GROQ_MODEL", DEFAULT_MODEL),
        api_key=os.getenv("GROQ_API_KEY"),
        temperature=temperature,
        **kwargs,
    )


def structured(llm: ChatGroq, schema):
    """Structured output via Groq's JSON-schema mode.

    Tool-calling mode fails on short answers with gpt-oss models ("Tool choice is
    required, but model did not call a tool"), so constrain the reply to the schema instead.
    """
    return llm.with_structured_output(schema, method="json_schema")
