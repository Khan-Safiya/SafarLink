"""Write the AI service's OpenAPI schema to a file without starting a server.

    python -m scripts.dump_openapi [openapi.json]

The client generates its TypeScript types from this file (`pnpm -C client gen:types`), and CI fails if
the committed schema or the generated types drift from the code.
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

CHATBOT_DIR = Path(__file__).resolve().parent.parent


def dump(out: Path) -> dict:
    # main.py refuses to import without keys; the schema doesn't need real ones.
    os.environ.setdefault("GROQ_API_KEY", "gsk_schema_dump")
    os.environ.setdefault("GOOGLE_MAPS_API_KEY", "AIza_schema_dump")
    if str(CHATBOT_DIR) not in sys.path:
        sys.path.insert(0, str(CHATBOT_DIR))
    import main

    schema = main.app.openapi()
    out.write_text(json.dumps(schema, indent=2, ensure_ascii=False, sort_keys=True) + "\n", encoding="utf-8")
    return schema


if __name__ == "__main__":
    dump(Path(sys.argv[1]) if len(sys.argv) > 1 else CHATBOT_DIR / "openapi.json")
