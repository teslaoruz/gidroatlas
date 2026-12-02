"""GidroAtlas MVP API: water objects and hydraulic structures of Kazakhstan.

Run from the project root:  .venv/bin/uvicorn app:app --app-dir backend --port 8000
"""
import hashlib
import hmac
import os
import secrets
import sqlite3
import time
from pathlib import Path
from typing import Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Query
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import priority as pr

ROOT = Path(__file__).resolve().parents[1]
DB = Path(os.environ.get("GIDROATLAS_DB", ROOT / "data" / "gidroatlas.db"))
SESSION_TTL = 12 * 3600

SCHEMA = """
create table if not exists users(
  id integer primary key, login text unique not null, password_hash text not null,
  role text not null check(role in ('guest','expert')));
create table if not exists sessions(
  token_hash text primary key, user_id integer not null references users(id), expires_at integer not null);
create table if not exists objects(
  id integer primary key, name text not null, name_kk text, name_en text, region text not null,
  object_kind text not null check(object_kind in ('water_body','structure')),
  resource_type text not null check(resource_type in ('lake','canal','reservoir')),
  structure_type text,
  water_type text not null check(water_type in ('fresh','saline')),
  fauna integer not null check(fauna in (0,1)),
  passport_date text not null,
  technical_condition integer not null check(technical_condition between 1 and 5),
  latitude real not null, longitude real not null,
  pdf_url text, tags text not null default '', source text not null default '',
  demo_attributes integer not null default 1,
  hazard_item integer);  -- item number in the official list of structures threatening the population (order 228-НҚ)
create index if not exists objects_region on objects(region);
"""

SORT_FIELDS = {
    "name": "name", "region": "region", "resource_type": "resource_type", "water_type": "water_type",
    "fauna": "fauna", "passport_date": "passport_date", "technical_condition": "technical_condition",
    "priority": "prio(technical_condition, passport_date)",
}
LABELS = {
    "resource_type": {"lake": "Озеро", "canal": "Канал", "reservoir": "Водохранилище"},
    "water_type": {"fresh": "Пресная", "saline": "Непресная"},
    "object_kind": {"water_body": "Водный объект", "structure": "Гидротехническое сооружение"},
    "structure_type": {"dam": "Плотина", "hydro_plant": "ГЭС", "weir": "Водослив / водосброс", "sluice_gate": "Шлюз-регулятор",
                       "lock_gate": "Шлюз"},
    "priority_level": pr.LEVELS,
}


# --- storage -------------------------------------------------------------------------------------

def connect(path: Path = DB) -> sqlite3.Connection:
    con = sqlite3.connect(path, check_same_thread=False)  # one connection per request; FastAPI may hop threads
    con.row_factory = sqlite3.Row
    con.create_function("prio", 2, pr.priority_score)  # not deterministic: depends on today's date
    con.create_function("ulower", 1, lambda s: s.lower() if s else s, deterministic=True)  # LIKE folds ASCII only
    con.executescript(SCHEMA)
    return con


def db():
    con = connect()
    try:
        yield con
        con.commit()
    finally:
        con.close()


def hash_password(password: str, salt: bytes | None = None) -> str:
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 200_000)
    return f"pbkdf2_sha256$200000${salt.hex()}${digest.hex()}"


def check_password(password: str, stored: str) -> bool:
    _, _, salt, _ = stored.split("$")
    return hmac.compare_digest(hash_password(password, bytes.fromhex(salt)), stored)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


# --- auth ----------------------------------------------------------------------------------------

def bearer(authorization: str | None) -> str | None:
    if authorization and authorization.lower().startswith("bearer "):
        return authorization[7:].strip() or None
    return None


def current_user(authorization: str | None = Header(None), con: sqlite3.Connection = Depends(db)) -> dict:
    """No token, an unknown or an expired one -> guest (the ТЗ: an unauthorised user works as a guest)."""
    token = bearer(authorization)
    if token:
        row = con.execute(
            "select u.id, u.login, u.role from sessions s join users u on u.id = s.user_id "
            "where s.token_hash = ? and s.expires_at > ?", (token_hash(token), int(time.time()))).fetchone()
        if row:
            return dict(row)
    return {"id": None, "login": None, "role": "guest"}


def require_expert(user: dict = Depends(current_user)) -> dict:
    if user["role"] != "expert":
        raise HTTPException(403, "Доступно только эксперту")
    return user


class Credentials(BaseModel):
    login: str
    password: str


app = FastAPI(title="GidroAtlas API", version="0.1.0",
              description="MVP: водные ресурсы и ГТС Казахстана, приоритизация обследований")


@app.post("/api/login")
def login(body: Credentials, con: sqlite3.Connection = Depends(db)):
    row = con.execute("select id, login, password_hash, role from users where login = ?", (body.login,)).fetchone()
    if not row or not check_password(body.password, row["password_hash"]):
        raise HTTPException(401, "Неверный логин или пароль")
    token, expires = secrets.token_urlsafe(32), int(time.time()) + SESSION_TTL
    con.execute("delete from sessions where expires_at <= ?", (int(time.time()),))
    con.execute("insert into sessions values (?, ?, ?)", (token_hash(token), row["id"], expires))
    return {"token": token, "role": row["role"], "login": row["login"], "expires_at": expires}


@app.post("/api/logout")
def logout(authorization: str | None = Header(None), con: sqlite3.Connection = Depends(db)):
    token = bearer(authorization)
    if token:
        con.execute("delete from sessions where token_hash = ?", (token_hash(token),))
    return {"ok": True}


@app.get("/api/me")
def me(user: dict = Depends(current_user)):
    return {"login": user["login"], "role": user["role"]}


# --- objects -------------------------------------------------------------------------------------

class Filters:
    """Query filters shared by the list, the map and the priority summary."""

    def __init__(
        self,
        q: str | None = Query(None, max_length=100, description="Поиск по названию и тегам"),
        region: str | None = None,
        resource_type: list[Literal["lake", "canal", "reservoir"]] = Query([]),
        object_kind: list[Literal["water_body", "structure"]] = Query([]),
        water_type: Literal["fresh", "saline"] | None = None,
        fauna: bool | None = None,
        hazard: bool | None = Query(None, description="В перечне ГТС, представляющих угрозу населению (приказ № 228-НҚ)"),
        date_from: str | None = Query(None, pattern=r"^\d{4}-\d{2}-\d{2}$"),
        date_to: str | None = Query(None, pattern=r"^\d{4}-\d{2}-\d{2}$"),
        condition: list[int] = Query([], description="Категории состояния 1–5"),
        priority_level: list[Literal["high", "medium", "low"]] = Query([]),
    ):
        if any(c < 1 or c > 5 for c in condition):
            raise HTTPException(422, "condition: значения 1–5")
        self.where, self.args = [], []
        if q:
            self.add("(ulower(name) like ? or ulower(tags) like ?)", *[f"%{q.lower()}%"] * 2)
        if region:
            self.add("region = ?", region)
        self.add_in("resource_type", resource_type)
        self.add_in("object_kind", object_kind)
        self.add_in("technical_condition", condition)
        if water_type:
            self.add("water_type = ?", water_type)
        if fauna is not None:
            self.add("fauna = ?", int(fauna))
        if hazard is not None:
            self.where.append("hazard_item is not null" if hazard else "hazard_item is null")
        if date_from:
            self.add("passport_date >= ?", date_from)
        if date_to:
            self.add("passport_date <= ?", date_to)
        self.priority_level = priority_level
        if priority_level:  # thresholds live in priority.py; keep SQL in step with them
            levels = {"high": f"prio(technical_condition, passport_date) >= {pr.HIGH}",
                      "medium": f"prio(technical_condition, passport_date) between {pr.MEDIUM} and {pr.HIGH - 1}",
                      "low": f"prio(technical_condition, passport_date) < {pr.MEDIUM}"}
            self.where.append("(" + " or ".join(levels[p] for p in priority_level) + ")")

    def add(self, clause, *args):
        self.where.append(clause)
        self.args += args

    def add_in(self, col, values):
        if values:
            self.add(f"{col} in ({','.join('?' * len(values))})", *values)

    @property
    def sql(self):
        return " where " + " and ".join(self.where) if self.where else ""


def present(row: sqlite3.Row, role: str) -> dict:
    o = dict(row)
    o["fauna"] = bool(o["fauna"])
    o["demo_attributes"] = bool(o["demo_attributes"])
    o["tags"] = [t for t in o["tags"].split(",") if t]
    if role == "expert":
        o["passport_age_years"] = pr.passport_age_years(o["passport_date"])
        o["priority"] = pr.priority_score(o["technical_condition"], o["passport_date"])
        o["priority_level"] = pr.priority_level(o["priority"])
    else:  # guest: map and objects only, no priorities, no passports (ТЗ, «Авторизация»)
        o.pop("pdf_url")
    return o


@app.get("/api/objects")
def list_objects(
    f: Filters = Depends(),
    sort: Literal[tuple(SORT_FIELDS)] = "name",
    order: Literal["asc", "desc"] = "asc",
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=5000),
    user: dict = Depends(current_user),
    con: sqlite3.Connection = Depends(db),
):
    if user["role"] != "expert" and (sort == "priority" or f.priority_level):
        raise HTTPException(403, "Приоритеты доступны только эксперту")
    total = con.execute(f"select count(*) from objects{f.sql}", f.args).fetchone()[0]
    rows = con.execute(
        f"select * from objects{f.sql} order by {SORT_FIELDS[sort]} {order}, id limit ? offset ?",
        [*f.args, page_size, (page - 1) * page_size]).fetchall()
    return {"items": [present(r, user["role"]) for r in rows], "total": total, "page": page,
            "page_size": page_size, "pages": -(-total // page_size)}


def get_row(con: sqlite3.Connection, object_id: int) -> sqlite3.Row:
    row = con.execute("select * from objects where id = ?", (object_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Объект не найден")
    return row


@app.get("/api/objects/{object_id}")
def get_object(object_id: int, user: dict = Depends(current_user), con: sqlite3.Connection = Depends(db)):
    return present(get_row(con, object_id), user["role"])


@app.get("/api/objects/{object_id}/priority")
def get_priority(object_id: int, _: dict = Depends(require_expert), con: sqlite3.Connection = Depends(db)):
    o = present(get_row(con, object_id), "expert")
    return {"id": o["id"], "score": o["priority"], "level": o["priority_level"],
            "level_label": pr.LEVELS[o["priority_level"]], "technical_condition": o["technical_condition"],
            "passport_age_years": o["passport_age_years"], "formula": pr.FORMULA}


@app.get("/api/objects/{object_id}/passport")
def get_passport(object_id: int, _: dict = Depends(require_expert), con: sqlite3.Connection = Depends(db)):
    """Passport: a real PDF link when one is loaded, otherwise the data for the placeholder modal."""
    o = present(get_row(con, object_id), "expert")
    return {"object": o, "pdf_url": o["pdf_url"], "number": f"ГА-{o['id']:05d}",
            "placeholder": not o["pdf_url"]}


@app.get("/api/priority/summary")
def priority_summary(f: Filters = Depends(), _: dict = Depends(require_expert),
                     con: sqlite3.Connection = Depends(db)):
    rows = con.execute(f"select technical_condition, passport_date, region, hazard_item from objects{f.sql}", f.args).fetchall()
    levels, regions = {"high": 0, "medium": 0, "low": 0}, {}
    for r in rows:
        lvl = pr.priority_level(pr.priority_score(r["technical_condition"], r["passport_date"]))
        levels[lvl] += 1
        if lvl == "high":
            regions[r["region"]] = regions.get(r["region"], 0) + 1
    return {"total": len(rows), "levels": levels, "hazard": sum(r["hazard_item"] is not None for r in rows),
            "high_by_region": sorted(regions.items(), key=lambda kv: -kv[1]),
            "formula": pr.FORMULA, "thresholds": {"high": pr.HIGH, "medium": pr.MEDIUM}}


@app.get("/api/meta")
def meta(con: sqlite3.Connection = Depends(db)):
    regions = [r[0] for r in con.execute("select distinct region from objects order by region")]
    dates = con.execute("select min(passport_date), max(passport_date) from objects").fetchone()
    return {"regions": regions, "labels": LABELS, "passport_dates": list(dates),
            "sort_fields": list(SORT_FIELDS)}


app.mount("/data", StaticFiles(directory=ROOT / "data" / "public", check_dir=False), name="data")
app.mount("/", StaticFiles(directory=ROOT / "frontend", html=True), name="frontend")
