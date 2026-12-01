"""Second OSM source: Nominatim search (keyword x region), for when Overpass is down or partial.

Writes data/nominatim_raw.json in the same element shape as fetch_osm.py, with the region in tag
"_region". Respects the Nominatim usage policy: 1 request per second, identifying User-Agent,
results cached per query in data/nominatim/ so a rerun does not repeat requests.
"""
import hashlib
import json
import pathlib
import time
import urllib.parse
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT, CACHE = ROOT / "data" / "nominatim_raw.json", ROOT / "data" / "nominatim"
URL = "https://nominatim.openstreetmap.org/search"
KEYWORDS = ["водохранилище", "плотина", "дамба", "ГЭС", "гидроузел", "канал", "озеро", "шлюз"]
REGIONS = ["Абайская область", "Акмолинская область", "Актюбинская область", "Алматинская область",
           "Атырауская область", "Восточно-Казахстанская область", "Жамбылская область", "Жетысуская область",
           "Западно-Казахстанская область", "Карагандинская область", "Костанайская область",
           "Кызылординская область", "Мангистауская область", "Павлодарская область",
           "Северо-Казахстанская область", "Туркестанская область", "Улутауская область",
           "Астана", "Алматы", "Шымкент"]


def get(params: dict) -> list:
    f = CACHE / (hashlib.sha1(json.dumps(params, sort_keys=True).encode()).hexdigest()[:16] + ".json")
    if f.exists():
        return json.loads(f.read_text())
    q = urllib.parse.urlencode({**params, "countrycodes": "kz", "format": "jsonv2", "limit": 40,
                                "addressdetails": 1, "extratags": 1, "namedetails": 1, "accept-language": "ru"})
    for attempt in range(5):
        try:
            req = urllib.request.Request(f"{URL}?{q}", headers={"User-Agent": "gidroatlas-mvp/0.1"})
            with urllib.request.urlopen(req, timeout=60) as r:
                data = json.load(r)
            f.write_text(json.dumps(data, ensure_ascii=False))
            time.sleep(1.1)
            return data
        except Exception as e:  # 429/5xx: back off and retry
            print("  error:", e, flush=True)
            time.sleep(10 * (attempt + 1))
    return []


def to_element(x: dict) -> dict | None:
    """Nominatim result -> Overpass-like element with the tags build_seed.py reads."""
    cat, typ, extra, names = x["category"], x["type"], x.get("extratags") or {}, x.get("namedetails") or {}
    name = names.get("name:ru") or names.get("name") or x.get("name")
    t = {k: v for k, v in names.items() if k in ("name", "name:ru", "name:kk", "name:en")}
    t.update({k: extra[k] for k in ("wikidata", "salt") if k in extra})
    if cat == "waterway" and typ in ("dam", "weir", "canal", "lock_gate", "sluice_gate"):
        t["waterway"] = typ
    elif cat == "man_made" and typ == "dam":
        t["man_made"] = "dam"
    elif cat == "power" and typ == "plant" and (extra.get("plant:source") == "hydro" or "ГЭС" in (name or "")):
        t.update({"power": "plant", "plant:source": "hydro"})
    elif (cat == "water" and typ in ("reservoir", "lake")) or (cat == "landuse" and typ == "reservoir") or \
            (cat == "natural" and typ == "water"):
        t["water"] = "reservoir" if typ == "reservoir" or "водохранилище" in (name or "").lower() else "lake"
    else:
        return None
    a = x.get("address") or {}
    region = a.get("state") or a.get("city")
    if not name or not region:
        return None
    t.update({"name:ru": name, "_region": region})
    return {"type": x["osm_type"], "id": x["osm_id"], "lat": float(x["lat"]), "lon": float(x["lon"]), "tags": t}


def main():
    CACHE.mkdir(parents=True, exist_ok=True)
    queries = [{"q": k} for k in KEYWORDS] + [{"q": f"{k} {r}"} for r in REGIONS for k in KEYWORDS]
    out, seen = [], set()
    for i, p in enumerate(queries, 1):
        for x in get(p):
            e = to_element(x)
            if e and (e["type"], e["id"]) not in seen:
                seen.add((e["type"], e["id"]))
                out.append(e)
        if i % 20 == 0:
            print(f"{i}/{len(queries)} queries, {len(out)} objects", flush=True)
    OUT.write_text(json.dumps({"elements": out}, ensure_ascii=False))
    print(f"{len(out)} objects -> {OUT}")


if __name__ == "__main__":
    main()
