"""Name cleaning for OSM names. Run: .venv/bin/python -m pytest scripts -q"""
from build_seed import clean_name


def test_clean_name():
    assert clean_name("Cадовское озеро") == "Садовское озеро"           # Latin C typed in a Cyrillic word
    assert clean_name("Алаайгырское водохранилище.") == "Алаайгырское водохранилище"
    assert clean_name("канал Камышинский") == "Канал Камышинский"
    assert clean_name("Lake Озеро") is None and clean_name("Озеро") is None  # generic only
    assert clean_name("оzero Teke") is None                              # still mixed scripts
    assert clean_name("Bugun Dam") == "Bugun Dam"
