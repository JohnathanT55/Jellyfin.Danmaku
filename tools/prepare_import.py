"""Prepare a private binding import from a verified media snapshot. Never upload source CSVs."""
import argparse
import csv
import json
from collections import Counter
from pathlib import Path
from uuid import UUID


def build(snapshot, provider):
    def read_csv(name):
        with (snapshot / name).open(encoding="utf-8-sig", newline="") as stream:
            return list(csv.DictReader(stream))

    def read_json(name):
        return json.loads((snapshot / name).read_text(encoding="utf-8-sig"))

    items = read_json("baseline.json")
    calibrated = snapshot / "timeline-lock" / "protected.json"
    protected = {UUID(r["jellyfin"]).hex: set(map(str, r["episodes"]))
                 for r in read_json("timeline-lock/protected.json")} if calibrated.is_file() else {}
    held = set()
    if (snapshot / "timing.csv").is_file():
        held.update(UUID(r["视频ID"]).hex for r in read_csv("timing.csv")
                    if "挂起" in r["本次结论"] or "挂起" in r["处理记录或保留理由"])
    seen = set()
    out = []
    for file, deferred in [("complete.csv", False), ("deferred.csv", True)]:
        for r in read_csv(file):
            key = UUID(r["视频ID"]).hex
            media = items[key]
            if key in seen or media["Type"] not in ("Movie", "Episode"):
                raise ValueError("Duplicate item or unsupported type")
            seen.add(key)
            ids = [s.strip() for s in r["御坂分集ID"].split(",") if s.strip()]
            if not all(v.isascii() and v.isdecimal() for v in ids) or len(ids) != len(set(ids)):
                raise ValueError("Invalid source list")
            if not deferred and not ids:
                raise ValueError("Missing binding")
            state = "deferred" if deferred else "bound"
            if key in protected:
                if set(ids) != protected[key]:
                    raise ValueError("Calibration mismatch")
                state = "calibrated"
            elif key in held or (deferred and ids):
                state = "hold"
            movie = media["Type"] == "Movie"
            out.append(dict(itemId=str(UUID(key)), size=media["Size"], ticks=media["RunTimeTicks"],
                            season=None if movie else media["ParentIndexNumber"],
                            episode=None if movie else media["IndexNumber"], state=state,
                            sources=[dict(providerId=str(UUID(provider)), episodeId=i) for i in ids]))
    if not set(protected).issubset(seen):
        raise ValueError("Missing calibrated item")
    return out


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("provider", type=UUID)
    parser.add_argument("--out", type=Path, help="Private JSON for the Dashboard. Omit for summary only.")
    opts = parser.parse_args()
    entries = build(opts.snapshot, str(opts.provider))
    print(len(entries), dict(Counter(r["state"] for r in entries)))
    if opts.out:
        opts.out.parent.mkdir(exist_ok=True, parents=True)
        with opts.out.open("x", encoding="utf-8") as stream:
            json.dump(dict(items=entries), stream, separators=(",", ":"))
