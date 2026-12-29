"""Build Jellyfin repository manifests and the matching release assets offline."""

import argparse
import hashlib
import io
import json
import re
import stat
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zipfile import BadZipFile, ZipFile

GUID = "6622d11b-15b9-4bef-aa3d-9f7bd500b62d"
NAME = "MakuFlow"
# Existing release URLs and archive names stay stable across display name changes.
ARCHIVE_PREFIX = "Danmaku"
COVER = Path(__file__).resolve().parents[1] / "docs/images/makuflow-rooftop.jpg"
DLL = "Jellyfin.Plugin.Danmaku.dll"
ABI = "12.0.0.0"
LEGACY_ABI = "10.11.0.0"
PACKAGE_KEYS = ("guid", "name", "description", "overview", "owner", "category")
VERSION_KEYS = ("version", "changelog", "targetAbi", "sourceUrl", "checksum", "timestamp")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def version_key(value):
    require(isinstance(value, str) and re.fullmatch(r"(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){3}", value),
            "Expected four canonical version numbers")
    parts = tuple(map(int, value.split(".")))
    require(max(parts) < 65535, "Version exceeds the assembly version range")
    return parts


def timestamp(value):
    if value is None:
        return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    require(isinstance(value, str) and "T" in value, "Expected an ISO 8601 UTC timestamp")
    instant = datetime.fromisoformat(value.replace("Z", "+00:00"))
    require(instant.utcoffset() == timedelta(0), "Timestamp must be UTC")
    return instant.isoformat().replace("+00:00", "Z")


def identity(data, *, previous=False):
    names = (NAME, "Danmaku") if previous else (NAME,)
    require(isinstance(data, dict) and data.get("guid") == GUID and data.get("name") in names,
            "Expected the MakuFlow plugin and its original GUID")


def package(blob, filename, abi=ABI):
    with ZipFile(io.BytesIO(blob)) as archive:
        require(sorted(archive.namelist()) == [DLL, "meta.json"], "Unexpected ZIP layout")
        for entry in archive.infolist():
            require(entry.file_size and not stat.S_ISLNK(entry.external_attr >> 16), "Invalid ZIP entry")
        require(archive.testzip() is None, "ZIP failed integrity check")
        meta = json.loads(archive.read("meta.json"))
    identity(meta)
    require(meta.get("autoUpdate") is True, "Catalog builds require autoUpdate=true")
    require(meta.get("assemblies") == [DLL] and meta.get("targetAbi") == abi, "Unexpected assembly or ABI")
    require(all(isinstance(meta.get(k), str) and meta[k].strip() for k in PACKAGE_KEYS), "Incomplete package metadata")
    version = meta.get("version")
    version_key(version)
    require(filename == f"{ARCHIVE_PREFIX}_{version}.zip", "ZIP filename and manifest version differ")
    return {key: meta[key] for key in PACKAGE_KEYS}, version


def asset_name(version, legacy):
    prefix = f"{ARCHIVE_PREFIX}_10.11" if legacy else ARCHIVE_PREFIX
    return f"{prefix}_{version}.zip"


# Releases before unified publication used four-part tags. The first 10.11
# preview reused 0.4.0.0, so only the original primary catalog is imported.
HISTORICAL = {"0.3.0.0": "12.4.0.0", "0.4.0.0": ABI}


def asset_url(repo, version, legacy):
    tag = version if version in HISTORICAL else version.rsplit(".", 1)[0]
    return f"https://github.com/{repo}/releases/download/v{tag}/{asset_name(version, legacy)}"


def history(path, repo):
    if path is None:
        return {}
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    require(isinstance(data, list) and len(data) == 1, "Use the previous single-plugin manifest from this release line")
    identity(data[0], previous=True)
    versions = data[0].get("versions")
    require(isinstance(versions, list) and versions, "Previous manifest has no versions")
    records = {}
    for row in versions:
        require(isinstance(row, dict) and all(isinstance(row.get(k), str) for k in VERSION_KEYS),
                "Incomplete previous version")
        version = row["version"]
        key = version_key(version)
        legacy = version not in HISTORICAL and key[-1] == 0
        if version not in HISTORICAL:
            require(key >= (0, 4, 1, 0) and key[-1] in (0, 1), "Unexpected build number")
        abi = HISTORICAL.get(version, LEGACY_ABI if legacy else ABI)
        require(row["targetAbi"] == abi, "Unexpected ABI in previous manifest")
        timestamp(row["timestamp"])
        require(version not in records, "Duplicate version in previous manifest")
        url = asset_url(repo, version, legacy)
        allowed = {url}
        # Catalogs published before the repository rename still use the original slug.
        if repo == "JohnathanT55/MakuFlow" and key <= (0, 4, 1, 1):
            for old_repo in ("JohnathanT55/Jellyfin.Danmaku", "JohnathanT55/LiuMuDanmaku"):
                allowed.add(asset_url(old_repo, version, legacy))
        require(row["sourceUrl"] in allowed, "Unexpected release URL in previous manifest")
        require(re.fullmatch(r"[0-9a-fA-F]{32}", row["checksum"]), "Invalid previous ZIP checksum")
        records[version] = {k: row[k] for k in VERSION_KEYS}
        records[version]["sourceUrl"] = url
    for version in records.keys() - HISTORICAL.keys():
        prefix, suffix = version.rsplit(".", 1)
        require(f"{prefix}.{1 - int(suffix)}" in records, "Missing matching build in previous manifest")
    return records


def build(archive, legacy_archive, repo, notes, output, previous=None, published=None):
    require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9_.-]+", repo)
            and repo.split("/")[1] not in (".", ".."), "Expected a GitHub owner/repository")
    modern, legacy = archive.read_bytes(), legacy_archive.read_bytes()
    info, current = package(modern, archive.name, ABI)
    other, preview = package(legacy, legacy_archive.name, LEGACY_ABI)
    require(info == other, "Inconsistent plugin metadata")
    key = version_key(current)
    require(key >= (0, 4, 1, 1) and key[-1] == 1 and version_key(preview) == key[:-1] + (0,),
            "Expected matching .1 and .0 builds of the same release")
    changes = notes.read_text(encoding="utf-8-sig").strip()
    require(changes, "Release notes are empty")
    records = history(previous, repo)
    require(not records or key >= max(map(version_key, records)), "Cannot publish an older release")
    date = timestamp(published)
    assets = {}
    for version, blob, abi in ((current, modern, ABI), (preview, legacy, LEGACY_ABI)):
        is_legacy = abi == LEGACY_ABI
        # Jellyfin verifies the MD5 of the exact ZIP served by sourceUrl.
        checksum = hashlib.md5(blob, usedforsecurity=False).hexdigest()
        old = records.get(version)
        if old:
            require(old["checksum"].lower() == checksum, "Version already published with a different ZIP")
        records[version] = dict(version=version, changelog=changes, targetAbi=abi,
                                sourceUrl=asset_url(repo, version, is_legacy), checksum=checksum,
                                timestamp=old["timestamp"] if old else date)
        target = output / asset_name(version, is_legacy)
        require(not target.exists() or target.read_bytes() == blob, "Output already contains a different ZIP")
        assets[target] = blob

    # The catalog supplies the cover separately from the versioned plugin ZIPs.
    tag = current.rsplit(".", 1)[0]
    info["imageUrl"] = f"https://github.com/{repo}/releases/download/v{tag}/{COVER.name}"
    cover = COVER.read_bytes()
    require(cover.startswith(b"\xff\xd8\xff") and cover.endswith(b"\xff\xd9"), "Invalid JPEG cover")
    output.mkdir(parents=True, exist_ok=True)
    (output / COVER.name).write_bytes(cover)
    for target, blob in assets.items():
        target.write_bytes(blob)
        digest = hashlib.sha256(blob).hexdigest()
        (output / (target.name + ".sha256")).write_text(f"{digest}  {target.name}\n", encoding="ascii", newline="\n")
    versions = [records[v] for v in sorted(records, key=version_key, reverse=True)]
    body = json.dumps([dict(info, versions=versions)], ensure_ascii=False, indent=2) + "\n"
    # Keep existing 10.11 subscriptions working, including after a server upgrade.
    for filename in ("manifest.json", "manifest-10.11.json"):
        (output / filename).write_text(body, encoding="utf-8", newline="\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--zip", dest="archive", required=True, type=Path)
    parser.add_argument("--repo", required=True, help="GitHub owner/repository")
    parser.add_argument("--notes", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--legacy-zip", dest="legacy_archive", required=True, type=Path)
    parser.add_argument("--previous", type=Path, help="Previous primary manifest.json")
    parser.add_argument("--timestamp", dest="published", help="UTC timestamp, e.g. 2026-12-27T18:00:00Z")
    args = parser.parse_args()
    try:
        build(**vars(args))
    except (OSError, BadZipFile, ValueError) as error:
        parser.error(str(error))
    print(f"Generated {args.output / 'manifest.json'}")


if __name__ == "__main__":
    main()
