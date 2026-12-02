"""Real data: the official list of hydraulic structures that threaten the population, with coordinates.

Source: order of the Minister of Water Resources and Irrigation of Kazakhstan of 10 September 2025
No. 228-НҚ (annex: 318 items, names only). Text: data/sources/mvri-228-2025.txt, extracted with
`pdftotext -layout` from https://www.cawater-info.net/bk/water_law/pdf/kz-p228-2025.pdf.

Each item is placed with Nominatim (OSM): first the structure itself (water or dam features only),
then the village or town the item names, with its district. `precision` records which one placed it;
an item neither finds stays in the output without coordinates and is not drawn on the map.
Writes data/hazard_list.json. Uses fetch_nominatim's cache and rate limit.
"""
import json
import pathlib
import re

from fetch_nominatim import CACHE, get

ROOT = pathlib.Path(__file__).resolve().parents[1]
SRC, OUT = ROOT / "data" / "sources" / "mvri-228-2025.txt", ROOT / "data" / "hazard_list.json"
ORDER = "Приказ МВРИ РК от 10.09.2025 № 228-НҚ"
STRUCTURE = re.compile(r"плотин|дамб|водослив", re.I)
OBJECT_CATS = {("natural", "water"), ("water", "reservoir"), ("water", "lake"), ("water", "pond"), ("landuse", "reservoir"),
               ("waterway", "dam"), ("waterway", "weir"), ("man_made", "dam"), ("landuse", "basin")}
PLACE = re.compile(r"(?:в селе|у села|села|в поселке|поселка|в городе|ближе к городу|в ауле)\s+([А-ЯЁ][\w-]+(?:\s[А-ЯЁ][\w-]+)?)")
DISTRICT_ADJ = re.compile(r"([А-ЯЁ][\w-]+)ского района")      # "Мендыкаринского района" -> "Мендыкаринский район"
RIVER = re.compile(r"на (?:реке|ручье) ([А-ЯЁ][\w-]+)")
DISTRICT_OF = re.compile(r"района ([А-ЯЁ][\w-]+(?: сал)?)")  # "района Биржан сал" -> "Биржан сал район"


def parse(text: str) -> list[tuple[int, str]]:
    body = text.split("Перечень гидротехнических сооружений, представляющих угрозу населению", 2)[-1]
    items: list[list] = []
    for line in body.splitlines():
        s = line.strip()
        if not s:
            continue
        m = re.match(r"^(\d{1,3})\.\s+(.*)$", s)
        if m and (not items or int(m[1]) == items[-1][0] + 1):  # numbering is strictly sequential
            items.append([int(m[1]), m[2]])
        elif items:
            items[-1][1] += " " + s  # wrapped line
    return [(n, re.sub(r"\s+", " ", t).strip().rstrip(".")) for n, t in items]


def core_name(text: str) -> str:
    """'Селетинское водохранилище на реке Селеты' -> 'Селетинское водохранилище'."""
    s = re.split(r"\s(?:на реке|на реках|на ручье|в селе|у села|в поселке|в городе|ближе|выше|ниже|на \d|в \d|района|"
                 r"[А-ЯЁ][\w-]+ского района)", text)[0]
    return s.replace('"', "").replace("«", "").replace("»", "").strip()


ALIASES = {"Астанинское водохранилище": "Вячеславское водохранилище"}  # renamed; OSM keeps the old name


def variants(name: str, text: str = "") -> list[str]:
    out = [ALIASES.get(name, name)]
    if re.search(r"\bШ", name):  # OSM often spells Шардара/Капшагай as Чардара/Капчагай
        out.append(re.sub(r"Ш", "Ч", name, count=1))
    if "Капшаг" in name:
        out.append(name.replace("Капшаг", "Капчаг"))
    if re.match(r"(Верхне|Нижне|Средне)-", name):  # OSM writes "Верхнетобольское"
        out.append(re.sub(r"^(\w+)-(\w)", lambda m: m[1] + m[2].lower(), name))
    river = re.search(r"на реке ([А-ЯЁ][\w-]+(?:-[А-ЯЁ][\w-]+)?)", text)
    if river and "одохранилищ" in name:  # reservoirs are often mapped under the river's name
        out += [f"водохранилище {river[1]}", f"{river[1]} водохранилище"]
    return out


GENERIC = {"водохранилище", "плотина", "пруд", "пруда", "дамба", "защитная", "защищающая", "водоподъемная", "нижний",
           "водослив", "верхний", "№", "система", "лиманного", "орошения"}


def region_of(x: dict) -> str | None:
    a = x.get("address") or {}
    return a.get("state") or a.get("city")


WRONG_NAMESAKE = {14}  # Nominatim's only "Сергеевское водохранилище" is the small one near Rudny on the Tobol (item 36)


def find_object(name: str, text: str = "") -> dict | None:
    if not [w for w in re.findall(r"[\w-]+", name.lower()) if w not in GENERIC and not w.isdigit()]:
        return None  # "Плотина №4": nothing to tell it from any other dam
    for q in variants(name, text):
        for x in get({"q": q}):
            if (x["category"], x["type"]) in OBJECT_CATS:
                return x
    return None


def is_place(x: dict) -> bool:
    return x["category"] == "place" or x.get("addresstype") in ("village", "town", "city", "hamlet")


def find_place(text: str) -> dict | None:
    """The village or town the item names. Village names repeat across the country, so a hit is kept only if it lies
    in the district the item names, or, with no district named, if the hits for the name lie in one region (if the
    item names a river, only hits in the river's regions count)."""
    m = PLACE.search(text)
    if not m:
        return None
    place = re.sub(r"\s[А-ЯЁ][\w-]+(?:ского|ской)$", "", m[1])  # drop a district adjective caught as a 2nd word
    adj, of = DISTRICT_ADJ.search(text), DISTRICT_OF.search(text)
    stem = adj[1] if adj else of[1].split()[0] if of else ""  # "Карасуского района" -> "Карасу"
    queries = ([f"{place} {stem}ский район" if adj else f"{place} {of[1]} район"] if stem else []) + [place]
    hits = [x for q in queries for x in get({"q": q}) if is_place(x)]
    if stem:
        hits = [x for x in hits if stem in " ".join((x.get("address") or {}).values())]
    river = RIVER.search(text)
    if river and len({region_of(x) for x in hits}) > 1:
        river_regions = {region_of(x) for x in get({"q": f"река {river[1]}"}) if x["category"] == "waterway"}
        hits = [x for x in hits if region_of(x) in river_regions]
    return hits[0] if hits and len({region_of(x) for x in hits}) == 1 else None


def main():
    CACHE.mkdir(parents=True, exist_ok=True)
    out, used = [], set()
    for n, text in parse(SRC.read_text()):
        hit, precision = None if n in WRONG_NAMESAKE else find_object(core_name(text), text), "object"
        if hit and (hit["osm_type"], hit["osm_id"]) in used:
            hit = None  # a list name used twice: the first (larger) item keeps the feature
        if hit:
            used.add((hit["osm_type"], hit["osm_id"]))
        else:
            hit, precision = find_place(text), "settlement"
        out.append({"n": n, "text": text, "kind": "structure" if STRUCTURE.search(text) else "water_body",
                    "precision": precision if hit else None,
                    "lat": float(hit["lat"]) if hit else None, "lon": float(hit["lon"]) if hit else None,
                    "region": region_of(hit) if hit else None, "osm": f"{hit['osm_type']}/{hit['osm_id']}" if hit else None,
                    "source": ORDER})
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=1))
    by = {p: sum(o["precision"] == p for o in out) for p in ("object", "settlement", None)}
    print(f"{len(out)} items: {by['object']} by object, {by['settlement']} by settlement, {by[None]} unplaced -> {OUT}")


if __name__ == "__main__":
    main()
