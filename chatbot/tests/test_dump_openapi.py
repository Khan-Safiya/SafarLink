import json

from scripts.dump_openapi import dump


def test_dumps_a_schema_with_the_planner_models(tmp_path):
    out = tmp_path / "openapi.json"
    dump(out)
    schema = json.loads(out.read_text(encoding="utf-8"))
    assert "PlanResponse" in schema["components"]["schemas"]
    assert "/v2/plan" in schema["paths"] and "/v2/plan/stream" in schema["paths"]
    assert "/metrics" not in schema["paths"]
