from planner.nodes.rank import rank
from planner.state import Candidate, TripRequest


def cand(mode, fare, minutes, walk=0, rain_walk=0, distance_m=5000, alt=0):
    return Candidate(mode=mode, alternative=alt, distance_m=distance_m, duration_s=minutes * 60,
                     start_address="A", end_address="B", walking_m=walk, fare_inr=fare,
                     rain_exposed_walk_m=rain_walk)


def run(cands, weather=None, **req):
    state = {"candidates": cands, "request": TripRequest(intent="trip", **req)}
    if weather is not None:
        state["weather"] = weather
    return rank(state)


# With two candidates min-max puts them at 0 and 1; a slow, pricey third option keeps the
# two contenders close so a 0.3 penalty can decide between them.
def slow(mode):
    return cand(mode, 150, 60, alt=9)


def winner(out):
    return out["ranked"][0].candidate.mode


BUS = cand("bus", 20, 40)
METRO = cand("metro", 60, 30)
AUTO = cand("auto", 150, 20)


def test_cost_vs_time_weights_change_the_winner():
    assert winner(run([BUS, METRO, AUTO], optimise="cost")) == "bus"
    assert winner(run([BUS, METRO, AUTO], optimise="time")) == "auto"
    assert winner(run([BUS, METRO, AUTO], optimise="balanced")) == "metro"


def test_ranked_is_sorted_by_ascending_score_and_recommended_is_first():
    ranked = run([BUS, METRO, AUTO])["ranked"]
    scores = [r.score for r in ranked]
    assert scores == sorted(scores)
    assert "recommended" in ranked[0].labels
    assert sum("recommended" in r.labels for r in ranked) == 1


def test_labels_cheapest_fastest_best_value():
    ranked = {r.candidate.mode: r for r in run([BUS, METRO, AUTO])["ranked"]}
    assert "cheapest" in ranked["bus"].labels
    assert "fastest" in ranked["auto"].labels
    # fare per minute: bus 0.5, metro 2.0, auto 7.5
    assert "best_value" in ranked["bus"].labels


def test_best_value_can_differ_from_cheapest():
    cheap_slow = cand("bus", 20, 80)       # 0.25 / min
    value = cand("metro", 22, 110)         # 0.2 / min
    ranked = {r.candidate.mode: r for r in run([cheap_slow, value])["ranked"]}
    assert "cheapest" in ranked["bus"].labels
    assert "best_value" in ranked["metro"].labels


def test_single_candidate_holds_every_label():
    # avoid_modes is applied upstream (fetch); ranking just handles what is left.
    out = run([METRO], avoid_modes=["bus", "auto"])
    assert len(out["ranked"]) == 1
    only = out["ranked"][0]
    assert set(only.labels) == {"cheapest", "fastest", "best_value", "recommended"}
    assert only.score == 0


def test_zero_candidates_gives_empty_ranking_and_trace():
    out = run([])
    assert out["ranked"] == []
    entry = out["trace"][0]
    assert entry["node"] == "rank" and entry["llm_calls"] == 0 and entry["google_calls"] == 0
    assert entry["ms"] >= 0


def test_women_safety_demotes_bus():
    bus = cand("bus", 20, 30)
    metro = cand("metro", 25, 32)
    assert winner(run([bus, metro, slow("auto")])) == "bus"
    assert winner(run([bus, metro, slow("auto")], women_safety=True)) == "metro"


def test_women_safety_penalises_long_walks():
    short = cand("metro", 30, 30, walk=200)
    long_walk = cand("metro", 28, 29, walk=900, alt=1)
    assert run([short, long_walk, slow("auto")])["ranked"][0].candidate.alternative == 1
    assert run([short, long_walk, slow("auto")], women_safety=True)["ranked"][0].candidate.alternative == 0


def test_max_walk_penalty():
    walky = cand("metro", 20, 30, walk=1200)
    auto = cand("auto", 100, 25, walk=0)
    assert winner(run([walky, auto, slow("bus")])) == "metro"
    assert winner(run([walky, auto, slow("bus")], max_walk_m=500)) == "auto"


def test_heavy_rain_penalises_exposed_walks_and_tags_reasons():
    wet = cand("bus", 20, 30, rain_walk=600)
    dry = cand("metro", 25, 32, rain_walk=100)
    assert winner(run([wet, dry, slow("auto")], weather={"is_heavy_rain": False})) == "bus"
    out = run([wet, dry, slow("auto")], weather={"is_heavy_rain": True})
    assert winner(out) == "metro"
    assert all("rain=heavy" in r.reasons for r in out["ranked"])
    assert all("rain=heavy" not in r.reasons for r in run([wet, dry])["ranked"])


def test_comfort_weighs_walking():
    walky = cand("bus", 20, 30, walk=1500)
    comfy = cand("auto", 40, 30, walk=0)
    assert winner(run([walky, comfy, slow("metro")], optimise="balanced")) == "bus"
    assert winner(run([walky, comfy, slow("metro")], optimise="comfort")) == "auto"


def test_all_equal_values_normalise_to_zero():
    a, b = cand("bus", 20, 30), cand("metro", 20, 30)
    assert [r.score for r in run([a, b])["ranked"]] == [0, 0]


def test_reasons_are_exact_strings():
    c = Candidate(mode="metro", alternative=0, distance_m=3249, duration_s=2470, start_address="A",
                  end_address="B", walking_m=650, fare_inr=28.0)
    d = Candidate(mode="auto", alternative=0, distance_m=3000, duration_s=900, start_address="A",
                  end_address="B", fare_inr=56.25)
    ranked = {r.candidate.mode: r for r in run([c, d])["ranked"]}
    m = ranked["metro"].reasons
    assert m[:5] == ["mode=metro", "fare_inr=28", "duration_min=41", "distance_km=3.2", "walk_m=650"]
    assert "label=cheapest" in m
    a = ranked["auto"].reasons
    assert a[:5] == ["mode=auto", "fare_inr=56.2", "duration_min=15", "distance_km=3.0", "walk_m=0"]
    assert "label=fastest" in a
