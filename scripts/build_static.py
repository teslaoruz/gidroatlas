"""Build the static GitHub Pages demo into docs/ from data/gidroatlas.db and frontend/.

The page answers its /api/* calls in the browser (frontend/static-api.js) from docs/data/*.json,
so it needs no server. Roles there are cosmetic: everything in objects.json is public.
Run after build_seed.py:  .venv/bin/python scripts/build_static.py
"""
import hashlib
import json
import os
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
import app  # noqa: E402
import priority as pr  # noqa: E402

OUT, FRONT = ROOT / "docs", ROOT / "frontend"


def main():
    con = app.connect()
    objects = []
    for row in con.execute("select * from objects order by id"):
        o = app.present(row, "expert")
        for k in ("priority", "priority_level", "passport_age_years"):  # computed in the browser from today's date
            o.pop(k)
        objects.append(o)
    meta = app.meta(con) | {
        "formula": pr.FORMULA, "thresholds": {"high": pr.HIGH, "medium": pr.MEDIUM},
        "expert_sha256": hashlib.sha256(os.environ.get("GIDROATLAS_EXPERT_PASSWORD", "expert2026").encode()).hexdigest(),
    }
    (OUT / "data").mkdir(parents=True, exist_ok=True)
    for name in ("app.js", "i18n.js", "style.css", "static-api.js"):
        shutil.copy(FRONT / name, OUT / name)
    html = (FRONT / "index.html").read_text()
    tag = '<script src="app.js"></script>'
    assert tag in html, "index.html no longer loads app.js the expected way"
    (OUT / "index.html").write_text(html.replace(tag, '<script src="static-api.js"></script>\n' + tag))
    shutil.copy(ROOT / "data" / "public" / "water_bodies.geojson", OUT / "data" / "water_bodies.geojson")
    (OUT / "data" / "objects.json").write_text(json.dumps(objects, ensure_ascii=False, separators=(",", ":")))
    (OUT / "data" / "meta.json").write_text(json.dumps(meta, ensure_ascii=False))
    (OUT / ".nojekyll").write_text("")
    print(f"{len(objects)} objects -> {OUT}")


if __name__ == "__main__":
    main()
