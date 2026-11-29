"""Build the public price file. It contains market data only."""
import json
import math
import sys
from datetime import date, datetime
from pathlib import Path

SOURCE = "Gramhane"
SEED_PATH = Path(__file__).with_name("gramhane-history.json")
KEYS = {
    "USD": ("kurlar", "USD"),
    "EUR": ("kurlar", "EUR"),
    "Gram altın": ("kurlar", "ALTIN"),
    "Çeyrek altın": ("ziynet_ve_diger", "Çeyrek (Yeni)"),
    "Yarım altın": ("ziynet_ve_diger", "Yarım (Yeni)"),
    "Tam altın": ("ziynet_ve_diger", "Ziynet Lira (Yeni)"),
    "Cumhuriyet altını": ("ziynet_ve_diger", "Cumhuriyet"),
    "22 ayar bilezik (gram)": ("ziynet_ve_diger", "22 Ayar Bilezik"),
}


def valid_rates(values):
    return set(values) == {"TL", *KEYS} and values["TL"] == 1 and all(
        type(value) in (int, float) and math.isfinite(value) and value > 0
        for value in values.values()
    )


def parse_time(value):
    return datetime.strptime(value, "%Y-%m-%d %H:%M:%S")


def valid_history(history):
    return all(date.fromisoformat(day).isoformat() == day and valid_rates(rates)
               for day, rates in history.items())


def build(feed_path, previous_path):
    # Gramhane's published historical sale prices for the month before launch.
    history = json.loads(SEED_PATH.read_text(encoding="utf-8"))
    if not valid_history(history):
        raise ValueError("Invalid historical seed")
    previous = None
    if previous_path.exists():
        previous = json.loads(previous_path.read_text())
        if (previous["source"] != SOURCE or not valid_rates(previous["rates"])
                or not valid_history(previous["history"])):
            raise ValueError("Invalid previously published prices")
        parse_time(previous["asOf"])
        history.update(previous["history"])
        previous["history"] = history

    try:
        feed = json.loads(feed_path.read_text())
        if feed["meta"]["status"] != "success":
            raise ValueError("Unsuccessful price feed")
        timestamp = parse_time(feed["meta"]["tarih"])
        as_of = timestamp.isoformat(sep=" ")
        rates = {"TL": 1}
        for unit, (group, key) in KEYS.items():
            rates[unit] = float(feed[group][key]["satis"])
        if not valid_rates(rates):
            raise ValueError("Invalid sale price")
    except (OSError, KeyError, TypeError, ValueError) as error:
        if previous is None:
            raise
        print(f"::warning::Using last published prices: {error}", file=sys.stderr)
        return previous

    if previous and timestamp < parse_time(previous["asOf"]):
        print("::warning::Price feed timestamp went backwards", file=sys.stderr)
        return previous

    history[timestamp.date().isoformat()] = rates
    return {"source": SOURCE, "asOf": as_of, "rates": rates, "history": history}


if __name__ == "__main__":
    feed, previous, output = map(Path, sys.argv[1:])
    result = build(feed, previous)
    output.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n",
                      encoding="utf-8")
    print(f'{len(result["rates"])} prices, {len(result["history"])} dates, {result["asOf"]}')
