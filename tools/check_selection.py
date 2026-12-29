"""Exercise Jellyfin package selection against the actual release files, offline."""

import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile


def check(condition, detail):
    if not condition:
        raise ValueError(detail)


def number(version):
    return tuple(map(int, version.split(".")))


def select(rows, server, installed=None):
    # InstallationManager filters by minimum ABI and prefers the highest
    # VersionNumber. An update must be strictly newer than the installed plugin.
    candidates = (r for r in rows if number(r["targetAbi"]) <= server
                  and (installed is None or number(r["version"]) > number(installed)))
    return max(candidates, key=lambda r: number(r["version"]), default=None)


def verify(directory, version, repo):
    primary = (directory / "manifest.json").read_bytes()
    check(primary == (directory / "manifest-10.11.json").read_bytes(), "Old subscription differs")
    [plugin] = json.loads(primary)
    check(plugin["guid"] == "6622d11b-15b9-4bef-aa3d-9f7bd500b62d" and plugin["name"] == "MakuFlow",
          "Unexpected plugin identity")
    cover = "makuflow-rooftop.jpg"
    check(plugin.get("imageUrl") == f"https://github.com/{repo}/releases/download/v{version}/{cover}",
          "Incorrect catalog cover URL")
    check((directory / cover).read_bytes() == (Path(__file__).resolve().parents[1] / "docs/images" / cover).read_bytes(),
          "Published cover differs from project artwork")
    rows = plugin["versions"]
    versions = [number(r["version"]) for r in rows]
    check(versions == sorted(set(versions), reverse=True), "Unsorted or duplicate versions")
    servers = [((10, 11, patch, 0), "10.11.0.0", f"{version}.0", "Danmaku_10.11") for patch in range(12)]
    servers += [((12, minor, 0, 0), "12.0.0.0", f"{version}.1", "Danmaku") for minor in range(5)]
    check(select(rows, (10, 10, 7, 0)) is None, "10.10 should not get a package")
    checked = set()
    for server, abi, expected, prefix in servers:
        for installed in (None, "0.4.0.0", f"{version}.0" if server[0] == 12 else "0.3.0.0"):
            row = select(rows, server, installed)
            check(row and row["version"] == expected and row["targetAbi"] == abi,
                  f"{server} with {installed} should select {expected}")
        check(select(rows, server, expected) is None, f"Unexpected update on {server}")
        check(select(rows, server, f"{version}.1") is None, "Unexpected downgrade")
        if expected in checked:
            continue
        name = f"{prefix}_{expected}.zip"
        url = f"https://github.com/{repo}/releases/download/v{version}/{name}"
        check(row["sourceUrl"] == url, f"Incorrect download link for {expected}")
        blob = (directory / name).read_bytes()
        check(hashlib.md5(blob, usedforsecurity=False).hexdigest() == row["checksum"], f"MD5 differs for {name}")
        digest = hashlib.sha256(blob).hexdigest()
        check((directory / (name + ".sha256")).read_text("ascii") == f"{digest}  {name}\n",
              f"SHA-256 differs for {name}")
        with ZipFile(directory / name) as archive:
            meta = json.loads(archive.read("meta.json"))
            check(archive.testzip() is None and sorted(archive.namelist()) == ["Jellyfin.Plugin.Danmaku.dll", "meta.json"],
                  f"Unexpected archive contents for {name}")
        check(meta["version"] == expected and meta["targetAbi"] == abi and meta["autoUpdate"] is True
              and meta["guid"] == plugin["guid"] and meta["name"] == plugin["name"], f"Wrong metadata in {name}")
        checked.add(expected)
        print(f"Jellyfin {abi} and later in this series -> {name}")
    print(f"PASS: {len(servers)} server versions, new installs, upgrades, 10.10 exclusion and both subscriptions")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--version", required=True)
    parser.add_argument("--repo", required=True)
    verify(**vars(parser.parse_args()))
