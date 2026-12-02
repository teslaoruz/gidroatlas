"""Build data/gidroatlas.db and data/public/water_bodies.geojson.

Inputs:
  data/osm_raw.json            named water bodies and hydraulic structures per region (scripts/fetch_osm.py)
  data/nominatim_raw.json      the same kinds found through Nominatim search (scripts/fetch_nominatim.py)
  ../geoai/polygons_geojson/lakes   HydroLAKES outlines of major lakes and reservoirs (GeoAI project)

Real: names, coordinates, regions, object kind, salinity tag (OpenStreetMap), outlines (HydroLAKES).
Demo: technical condition, passport date, fauna. No open source holds them, so they are drawn from a
fixed seed per object and every such row carries demo_attributes = 1.
"""
import json
import os
import re
import random
import sys
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
import app  # noqa: E402  (schema, password hashing)

GEOAI_LAKES = Path(os.environ.get("GEOAI_LAKES", ROOT.parent / "geoai" / "polygons_geojson" / "lakes"))
GENERIC = {"водохранилище", "су", "су қоймасы", "пруд", "озеро", "канал", "плотина", "дамба", "шлюз", "гэс", "водосброс"}
STRUCTURES = {"dam": "reservoir", "hydro_plant": "reservoir", "weir": "canal", "sluice_gate": "canal", "lock_gate": "canal"}
SALINE_WORDS = ("арал", "каспий", "тенгиз", "алаколь", "сор", "солончак")


def kind_of(t: dict) -> str | None:
    if t.get("waterway") in STRUCTURES:
        return t["waterway"]
    if t.get("man_made") == "dam":
        return "dam"
    if t.get("power") == "plant" and t.get("plant:source") == "hydro":
        return "hydro_plant"
    if t.get("water") == "reservoir":
        return "reservoir"
    if t.get("water") == "lake":
        return "lake"
    if t.get("waterway") == "canal":
        return "canal"
    return None


def keep(name: str, kind: str) -> bool:
    n = name.lower().strip()
    if n in GENERIC or len(n) < 4 or n.startswith(('"', "«")) or re.fullmatch(r"(дамба|плотина|шлюз) ?№? ?\d+", n):
        return False
    if kind == "canal":  # OSM canal ways include every named ditch; keep the ones called a canal
        return "канал" in n or "canal" in n
    return True


# shortcut: hand-set (Russian, Kazakh) names for notable objects OSM names only in English; extend when the data grows
NAMES = {"way/397624493": ("Шардаринская плотина", "Шардара бөгені"),
         "way/792118582": ("Плотина Бугуньского водохранилища", "Бөген су қоймасының бөгеті")}
LOOKALIKE = str.maketrans("aceopxyABCEHKMOPTX", "асеорхуАВСЕНКМОРТХ")  # Latin letters typed inside Cyrillic words
CYR, LAT = re.compile("[а-яёА-ЯЁ]"), re.compile("[a-zA-Z]")
GENERIC_WORDS = {"lake", "озеро", "dam", "плотина", "reservoir", "водохранилище", "канал", "canal"}


def clean_name(name: str) -> str | None:
    """OSM name -> display name; None when it is garbled or only a generic word."""
    words = [w.translate(LOOKALIKE) if CYR.search(w) else w for w in name.strip().rstrip(".").split()]
    if not words or any(CYR.search(w) and LAT.search(w) for w in words) or not {w.lower() for w in words} - GENERIC_WORDS:
        return None
    n = " ".join(words)
    return n[0].upper() + n[1:]


def demo_attributes(key: str, resource_type: str) -> dict:
    rnd = random.Random(key)
    start = date(2016, 1, 1)  # passports from the last decade: older ones push almost every object into "high"
    return {
        "technical_condition": rnd.choices([1, 2, 3, 4, 5], weights=[18, 27, 27, 18, 10])[0],
        "passport_date": (start + timedelta(days=rnd.randrange((date(2025, 12, 31) - start).days))).isoformat(),
        "fauna": int(rnd.random() < {"lake": 0.85, "reservoir": 0.8, "canal": 0.3}[resource_type]),
    }


def objects_from_osm(elements: list) -> list[dict]:
    out, seen, region = [], set(), None
    for e in elements:
        t = e.get("tags", {})
        if e["type"] == "area":
            region = t.get("name:ru") or t.get("name")
            continue
        kind = kind_of(t)
        ru_kk = NAMES.get(f"{e['type']}/{e['id']}", (None, None))
        name = clean_name(ru_kk[0] or t.get("name:ru") or t.get("name") or "") or ""
        if not kind or not name or not keep(name, kind):
            continue
        reg = t.get("_region", region)  # Nominatim rows carry their region; Overpass rows follow an area row
        # a canal is many ways: one object per name and region; a lake spanning two regions: first region
        key = (name.lower(), reg) if kind == "canal" else (e["type"], e["id"])
        if key in seen:
            continue
        seen.add(key)
        lat, lon = (e["lat"], e["lon"]) if "lat" in e else (e["center"]["lat"], e["center"]["lon"])
        structure = kind in STRUCTURES
        resource_type = STRUCTURES[kind] if structure else kind
        saline = t.get("salt") == "yes" or (kind == "lake" and any(w in name.lower() for w in SALINE_WORDS))
        tags = [app.LABELS["object_kind"]["structure" if structure else "water_body"],
                app.LABELS["resource_type"][resource_type], *([app.LABELS["structure_type"][kind]] if structure else []),
                *(t[k] for k in ("name", "name:kk", "name:en") if t.get(k) and t[k] != name)]
        latin = t.get("name") if t.get("name") and not CYR.search(t["name"]) else None  # e.g. "Chardara Dam"
        out.append({
            "name": name, "name_kk": clean_name(ru_kk[1] or t.get("name:kk") or ""), "name_en": clean_name(t.get("name:en") or latin or ""),
            "region": reg, "object_kind": "structure" if structure else "water_body",
            "resource_type": resource_type, "structure_type": kind if structure else None,
            "water_type": "saline" if saline else "fresh",
            "latitude": round(lat, 5), "longitude": round(lon, 5), "pdf_url": None,
            "tags": ",".join(dict.fromkeys(x.replace(",", " ") for x in tags)),
            "source": f"OpenStreetMap {e['type']}/{e['id']}",
            **demo_attributes(f"{e['type']}/{e['id']}/{name}", resource_type),
        })
    return out


HAZARD_TAG = "Угроза населению (№ 228-НҚ)"


def add_hazard_list(objects: list[dict], items: list[dict]) -> int:
    """Mark objects on the official threat list (order 228-НҚ) and add the listed ones OSM lacks.

    An item placed on a water or dam feature matches an object with the same OSM id, else the nearest object of the
    same kind within 3 km. Items placed only by their village become new objects at the village centre.
    """
    by_osm = {o["source"].removeprefix("OpenStreetMap "): o for o in objects}
    added = 0
    for it in items:
        if it["lat"] is None:
            continue  # not placed: kept in data/hazard_list.json, not drawn
        target = None
        if it["precision"] == "object":
            target = by_osm.get(it["osm"])
            if not target:
                near = [(dist2(o, it), o) for o in objects if o["object_kind"] == it["kind"]]
                d, o = min(near, key=lambda x: x[0], default=(None, None))
                target = o if d is not None and d < 0.03 ** 2 else None  # ~3 km
        if target and target.get("hazard_item") is None:
            target["hazard_item"] = it["n"]
            target["tags"] += "," + HAZARD_TAG
            continue
        structure = it["kind"] == "structure"
        region = it["region"] or min(objects, key=lambda o: dist2(o, it))["region"]
        where = "объекту" if it["precision"] == "object" else "населённому пункту"
        objects.append({
            "name": it["text"], "name_kk": None, "name_en": None, "region": region,
            "object_kind": it["kind"], "resource_type": "reservoir",
            "structure_type": ("weir" if "водослив" in it["text"].lower() else "dam") if structure else None,
            "water_type": "fresh", "latitude": round(it["lat"], 5), "longitude": round(it["lon"], 5), "pdf_url": None,
            "tags": ",".join([app.LABELS["object_kind"][it["kind"]], app.LABELS["resource_type"]["reservoir"], HAZARD_TAG]),
            "source": f"{it['source']}, п. {it['n']}; координаты по {where} (OSM {it['osm']})",
            "hazard_item": it["n"],
            **demo_attributes(f"hazard/{it['n']}", "reservoir"),
        })
        added += 1
    return added


def dist2(o: dict, it: dict) -> float:
    return (o["latitude"] - it["lat"]) ** 2 + ((o["longitude"] - it["lon"]) * 0.7) ** 2  # cos(45°) for longitude


def round_coords(c):
    return [round_coords(x) for x in c] if isinstance(c[0], list) else [round(c[0], 4), round(c[1], 4)]


def water_bodies_geojson() -> dict:
    meta = {m["file"]: m for m in json.loads((GEOAI_LAKES / "_sources.json").read_text())}
    feats = []
    for f in sorted(GEOAI_LAKES.glob("*.geojson")):
        for feat in json.loads(f.read_text())["features"]:
            p, m = feat["properties"], meta.get(f.name, {})
            feats.append({"type": "Feature", "geometry": {
                "type": feat["geometry"]["type"], "coordinates": round_coords(feat["geometry"]["coordinates"])},
                "properties": {"name": clean_name(m.get("name_ru") or p.get("Lake_name") or ""),
                               "name_kk": m.get("name_kk"), "name_en": m.get("name") or p.get("Lake_name"), "area_km2": p.get("Lake_area"),
                               "volume_mcm": p.get("Vol_total"), "depth_avg_m": p.get("Depth_avg"),
                               "source": "HydroLAKES v1.0"}})
    return {"type": "FeatureCollection", "features": feats}


def main():
    # Overpass (per region) first, then Nominatim search; duplicates are dropped by OSM id
    sources = [ROOT / "data" / f for f in ("osm_raw.json", "nominatim_raw.json")]
    raw = [e for f in sources if f.exists() for e in json.loads(f.read_text())["elements"]]
    objects = objects_from_osm(raw)
    hazard_file = ROOT / "data" / "hazard_list.json"
    hazard = json.loads(hazard_file.read_text()) if hazard_file.exists() else []
    added = add_hazard_list(objects, hazard)
    db = app.DB
    db.unlink(missing_ok=True)
    con = app.connect(db)
    cols = ["name", "name_kk", "name_en", "region", "object_kind", "resource_type", "structure_type", "water_type", "fauna",
            "passport_date", "technical_condition", "latitude", "longitude", "pdf_url", "tags", "source", "hazard_item"]
    con.executemany(f"insert into objects({','.join(cols)}) values ({','.join('?' * len(cols))})",
                    [[o.get(c) for c in cols] for o in objects])
    expert_pw = os.environ.get("GIDROATLAS_EXPERT_PASSWORD", "expert2026")
    con.executemany("insert into users(login, password_hash, role) values (?, ?, ?)",
                    [("expert", app.hash_password(expert_pw), "expert"),
                     ("guest", app.hash_password("guest"), "guest")])
    con.commit()
    public = ROOT / "data" / "public"
    public.mkdir(exist_ok=True)
    (public / "water_bodies.geojson").write_text(json.dumps(water_bodies_geojson(), ensure_ascii=False))
    n = {k: sum(o["object_kind"] == k for o in objects) for k in ("water_body", "structure")}
    regions = len({o["region"] for o in objects})
    print(f"{len(objects)} objects ({n['water_body']} water bodies, {n['structure']} structures), "
          f"{regions} regions -> {db}")
    print(f"threat list 228-НҚ: {sum(o.get('hazard_item') is not None for o in objects)} of {len(hazard)} items on the map "
          f"({added} added as new objects)")


if __name__ == "__main__":
    main()
