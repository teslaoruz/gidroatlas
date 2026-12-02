# GidroAtlas — MVP

An interactive map of Kazakhstan's water bodies and hydraulic structures (ГТС). It has object cards, filters, sorting, search, an inspection-priority dashboard and two roles: guest and expert.
It is built to the brief `ТЗ_ГидраАтлас.docx` (astanahub tech task).

**Live demo:** https://teslaoruz.github.io/gidroatlas/ (expert login `expert` / `expert2026`). Interface in Russian, Kazakh and English, light and dark theme.

![Map of Kazakhstan's water bodies coloured by technical condition](docs/screenshots/map.png)

## Run

```bash
uv venv .venv && uv pip install --python .venv/bin/python -r requirements.txt   # ~10 MB
.venv/bin/python scripts/build_seed.py        # builds data/gidroatlas.db from data/osm_raw.json
.venv/bin/uvicorn app:app --app-dir backend --port 8000
```

Open http://localhost:8000. The API docs (Swagger) are at http://localhost:8000/docs.
`./run.sh` runs all three steps.

### Static demo (GitHub Pages)

`docs/` holds a server-free build of the same app: `frontend/static-api.js` answers the `/api/*` calls in the browser from `docs/data/objects.json`.
Rebuild it after any change to the data or the frontend, then commit `docs/`:

```bash
.venv/bin/python scripts/build_static.py
```

GitHub Pages serves it from `main`, folder `/docs`. In this build the expert login is checked in the browser, so it only switches the view; every object is public in the JSON.
Real access control needs the FastAPI backend.

| Login | Password | Role |
|---|---|---|
| — (not signed in) | — | guest: map and objects only |
| `expert` | `expert2026` (or `$GIDROATLAS_EXPERT_PASSWORD` when you build the seed) | expert: priorities, table, passports |

The default password is for the demo only. Set `GIDROATLAS_EXPERT_PASSWORD` before any public showing.

## What the brief asks for, and where it is

| ТЗ | Where |
|---|---|
| Map, two switchable layers | `frontend/app.js`: water bodies, ГТС, HydroLAKES outlines |
| Condition colours 1–5 | `COLORS` in `app.js`; legend on the map |
| Hover: name + region; click: card | `app.js`, `openObject` |
| Card + «Открыть паспорт» | Shows a PDF when `pdf_url` is set, otherwise a placeholder modal with print to PDF |
| Filters (region, type, water, fauna, passport dates, condition) | `Filters` in `backend/app.py`. They apply to both the map and the table |
| Sorting on all 8 fields, asc/desc | `SORT_FIELDS`, done server-side |
| Search by name and tags | `q`, case-insensitive including Cyrillic; flies to the object and opens its card |
| Priority model | `backend/priority.py`: the only file to edit when you swap the formula |
| Roles, `POST /api/login`, `POST /api/logout` | `app.py`. Tokens are stored as hashes in `sessions` and expire after 12 h |
| DB: storage, filters, search, sorting, PDF links, extensible | SQLite (`data/gidroatlas.db`), `objects.pdf_url` |
| JSON API with pagination | `GET /api/objects?page=&page_size=&sort=&order=` |

## Priority formula: a bug in the brief

The brief writes `PriorityScore = (6 − состояние) × 3 + возраст паспорта`. It also says «чем хуже состояние (5) → тем выше приоритет», and it colours 5 red.
The written formula gives the *lowest* score to the worst condition. We implement the stated rule, `состояние × 3 + возраст паспорта (лет)`, and keep the brief's thresholds: ≥12 high, 6–11 medium, <6 low.
To use the literal formula instead, change one line in `backend/priority.py`.

## Data

- **Real:** names, coordinates, regions and object kinds from OpenStreetMap: dams, weirs, sluices, hydro power plants, reservoirs, lakes and canals. There are two fetchers: `scripts/fetch_osm.py` (Overpass, one query per region, complete but slow) and `scripts/fetch_nominatim.py` (Nominatim search, 8 keywords × 20 regions, the notable objects). `build_seed.py` merges both and drops duplicates by OSM id. Both cache per query, so a rerun resumes. The salinity tag also comes from OSM. Lake and reservoir outlines with area, volume and depth come from HydroLAKES, through the GeoAI project (`../geoai/polygons_geojson/lakes`).
- **Real: official threat list.** Order of the Minister of Water Resources and Irrigation No. 228-НҚ of 10.09.2025 lists 318 hydraulic structures that threaten the population (names only; text in `data/sources/`). `scripts/fetch_hazard_list.py` places each item with Nominatim: the structure itself, else the village it names. A village counts only when it lies in the district the item names, or when every village of that name lies in one region (narrowed to the regions of the river the item names); anything ambiguous stays unplaced rather than guessed. 79 of the 318 items are on the map, 41 of them as new objects (`hazard_item` holds the item number; filter `?hazard=true`). The rest stay in `data/hazard_list.json` without coordinates.
- **Demo:** technical condition, passport date and fauna. No open source holds them. They are drawn from a fixed seed per object, so they stay stable across rebuilds, and they are flagged `demo_attributes = 1` and labelled in the UI.

To load the customer's real data, fill the `objects` table (the schema is in `app.py`, `SCHEMA`) and set `demo_attributes = 0`.

## Layout

```
backend/app.py        API, auth, filters, static hosting
backend/priority.py   priority formula and thresholds
backend/test_app.py   API tests (pytest)
frontend/             index.html, app.js, i18n.js, style.css (MapLibre GL, no build step)
scripts/fetch_osm.py  OSM via Overpass (cached per region in data/osm/)
scripts/fetch_nominatim.py  OSM via Nominatim search (cached in data/nominatim/)
scripts/fetch_hazard_list.py  official threat list 228-НҚ -> data/hazard_list.json
scripts/build_seed.py DB + water_bodies.geojson
scripts/build_static.py  static GitHub Pages build into docs/
```

Tests: `.venv/bin/python -m pytest backend scripts -q`. Static build against the server: start the API on port 8765, then `node scripts/check_static.mjs`.

Translations live in `frontend/i18n.js` (interface) and in the `name_kk` / `name_en` columns (object names from OSM `name:kk` / `name:en`; Russian is the fallback).
