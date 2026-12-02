"""Parsing and place matching for the official threat list. Run: .venv/bin/python -m pytest scripts -q"""
import fetch_hazard_list as h


def test_parse_order_annex():
    items = h.parse(h.SRC.read_text())
    assert [n for n, _ in items] == list(range(1, 319))
    assert items[1][1] == "Селетинское водохранилище на реке Селеты"
    assert h.core_name(items[1][1]) == "Селетинское водохранилище"


def village(region, county):
    return {"category": "place", "type": "village", "lat": "50", "lon": "60",
            "address": {"state": region, "county": county}}


def test_find_place_keeps_only_unambiguous_villages(monkeypatch):
    hits = [village("Костанайская область", "Карасуский район"), village("Акмолинская область", "Целиноградский район")]
    monkeypatch.setattr(h, "get", lambda params: hits)
    assert h.find_place("Плотина в селе Степное Карасуского района")["address"]["state"] == "Костанайская область"
    assert h.find_place("Плотина в селе Степное") is None  # same name in two regions: no guess
