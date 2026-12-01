"""Fetch named water bodies and hydraulic structures of Kazakhstan from OpenStreetMap (Overpass),
grouped by region (admin_level=4). Output: data/osm_raw.json. Run once; the seed builder reads it."""
import json, pathlib, sys, time, urllib.parse, urllib.request

OUT = pathlib.Path(__file__).resolve().parents[1] / "data" / "osm_raw.json"
URLS = ["https://maps.mail.ru/osm/tools/overpass/api/interpreter", "https://overpass.private.coffee/api/interpreter",
        "https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]
CACHE = OUT.parent / "osm"
REGIONS = """
[out:json][timeout:120];
area["ISO3166-1"="KZ"][admin_level=2]->.kz;
rel(area.kz)["admin_level"="4"]["boundary"="administrative"]["ISO3166-2"~"^KZ-"];
out tags;
"""
# one region per request: the whole country in one query times out on the public server
QUERY = """
[out:json][timeout:600];
rel(%d);map_to_area->.r;
.r out tags;
(
    nwr(area.r)["waterway"~"^(dam|weir|lock_gate|sluice_gate)$"]["name"];
    nwr(area.r)["man_made"="dam"]["name"];
    nwr(area.r)["power"="plant"]["plant:source"="hydro"]["name"];
    nwr(area.r)["water"="reservoir"]["name"];
    nwr(area.r)["natural"="water"]["water"="lake"]["name"]["wikidata"];
    way(area.r)["waterway"="canal"]["name"];
  );
out center tags;
"""

def overpass(q):
    for attempt in range(20):
        req = urllib.request.Request(URLS[attempt % len(URLS)], data=urllib.parse.urlencode({"data": q}).encode(),
                                     headers={"User-Agent": "gidroatlas-mvp/0.1"})
        try:
            with urllib.request.urlopen(req, timeout=400) as r:
                d = json.load(r)
            if "remark" not in d and d["elements"]:  # some mirrors answer [] when their area index is missing
                return d["elements"]
            print("  remark:", d.get("remark", "empty result"))
        except Exception as e:  # 429/504 from the public server: wait and retry
            print("  error:", e)
        time.sleep(30)
    raise RuntimeError("Overpass failed 20 times")

def main():
    regions = overpass(REGIONS)
    CACHE.mkdir(exist_ok=True)
    out = []
    for reg in regions:  # cached per region, so a rerun resumes after a server failure
        f = CACHE / f'{reg["tags"]["ISO3166-2"]}.json'
        if not f.exists():
            print(reg["tags"].get("name:ru") or reg["tags"]["name"], flush=True)
            f.write_text(json.dumps(overpass(QUERY % reg["id"]), ensure_ascii=False))
        out += json.loads(f.read_text())
    OUT.write_text(json.dumps({"elements": out}, ensure_ascii=False))
    print(f"{len(regions)} regions, {len(out)} elements -> {OUT}")

if __name__ == "__main__":
    sys.exit(main())
