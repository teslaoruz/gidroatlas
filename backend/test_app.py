"""API checks against a throwaway DB. Run: .venv/bin/python -m pytest backend -q"""
import os
import sqlite3
import tempfile
from datetime import date
from pathlib import Path

DB_FILE = Path(tempfile.mkdtemp()) / "test.db"
os.environ["GIDROATLAS_DB"] = str(DB_FILE)

from fastapi.testclient import TestClient  # noqa: E402

import app  # noqa: E402
import priority as pr  # noqa: E402

ROWS = [  # name, region, kind, resource_type, water_type, fauna, passport_date, condition
    ("Плотина А", "Алматинская область", "structure", "reservoir", "fresh", 0, "2010-05-01", 5),
    ("Озеро Б", "Алматинская область", "water_body", "lake", "saline", 1, "2024-01-01", 1),
    ("Канал В", "Туркестанская область", "water_body", "canal", "fresh", 0, "2020-06-15", 3),
]


def setup_module():
    con = app.connect(DB_FILE)
    con.executemany("insert into objects(name, region, object_kind, resource_type, water_type, fauna, passport_date,"
                    " technical_condition, latitude, longitude, tags) values (?,?,?,?,?,?,?,?,43.0,77.0,'тег,Dam')", ROWS)
    con.execute("update objects set hazard_item = 5 where name = 'Плотина А'")  # on the official threat list
    con.execute("insert into users(login, password_hash, role) values ('expert', ?, 'expert')",
                (app.hash_password("pw"),))
    con.commit()


client = TestClient(app.app)


def expert_headers():
    r = client.post("/api/login", json={"login": "expert", "password": "pw"})
    assert r.status_code == 200 and r.json()["role"] == "expert"
    return {"Authorization": f"Bearer {r.json()['token']}"}


def test_priority_formula():
    today = date(2026, 12, 1)
    assert pr.passport_age_years("2010-12-02", today) == 15   # birthday not reached yet
    assert pr.priority_score(5, "2026-01-01", today) == 15    # worst condition -> highest score
    assert pr.priority_score(1, "2026-01-01", today) == 3
    assert [pr.priority_level(s) for s in (12, 11, 6, 5)] == ["high", "medium", "medium", "low"]


def test_guest_sees_map_but_no_priorities():
    r = client.get("/api/objects")
    assert r.status_code == 200 and r.json()["total"] == 3
    assert "priority" not in r.json()["items"][0] and "pdf_url" not in r.json()["items"][0]
    assert client.get("/api/objects?sort=priority").status_code == 403
    assert client.get("/api/objects/1/passport").status_code == 403
    assert client.get("/api/priority/summary").status_code == 403


def test_bad_login_and_logout():
    assert client.post("/api/login", json={"login": "expert", "password": "x"}).status_code == 401
    h = expert_headers()
    assert client.get("/api/me", headers=h).json()["role"] == "expert"
    client.post("/api/logout", headers=h)
    assert client.get("/api/me", headers=h).json()["role"] == "guest"


def test_filters_search_sort_paging():
    h = expert_headers()
    j = client.get("/api/objects?region=Алматинская область&condition=5", headers=h).json()
    assert [o["name"] for o in j["items"]] == ["Плотина А"] and j["items"][0]["priority_level"] == "high"
    assert client.get("/api/objects?q=озеро").json()["total"] == 1          # Cyrillic, case-insensitive
    assert client.get("/api/objects?q=dam").json()["total"] == 3            # tags
    j = client.get("/api/objects?sort=priority&order=desc&page_size=2", headers=h).json()
    assert j["items"][0]["name"] == "Плотина А" and j["pages"] == 2
    assert client.get("/api/objects?priority_level=high", headers=h).json()["total"] == 2  # 5*3+16, 3*3+6
    assert client.get("/api/objects?priority_level=low", headers=h).json()["total"] == 1   # 1*3+2
    assert client.get("/api/objects?date_from=2020-01-01&fauna=false").json()["total"] == 1
    assert client.get("/api/objects?condition=9").status_code == 422
    s = client.get("/api/priority/summary", headers=h).json()
    assert sum(s["levels"].values()) == 3 and s["hazard"] == 1
    j = client.get("/api/objects?hazard=true").json()
    assert j["total"] == 1 and j["items"][0]["hazard_item"] == 5
    assert client.get("/api/objects?hazard=false").json()["total"] == 2


def test_passport_placeholder():
    j = client.get("/api/objects/1/passport", headers=expert_headers()).json()
    assert j["placeholder"] is True and j["number"] == "ГА-00001"
    assert client.get("/api/objects/999").status_code == 404
