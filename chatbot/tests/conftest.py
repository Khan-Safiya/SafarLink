"""Make `evals` and `agents` importable whether pytest runs from `chatbot/` or the repo root."""
import os
import sys
from pathlib import Path

CHATBOT_DIR = Path(__file__).resolve().parent.parent
if str(CHATBOT_DIR) not in sys.path:
    sys.path.insert(0, str(CHATBOT_DIR))

# main.py refuses to import without these. Dummy values only (googlemaps wants an "AIza" prefix);
# no test calls the real APIs.
os.environ.setdefault("GROQ_API_KEY", "gsk_test_dummy")
os.environ.setdefault("GOOGLE_MAPS_API_KEY", "AIza_test_dummy")
