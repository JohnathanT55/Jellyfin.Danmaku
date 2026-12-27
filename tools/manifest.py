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
NAME = "Danmaku"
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


def identity(data):
    require(isinstance(data, dict) and data.get("guid") == GUID and data.get("name") == NAME,
            "Expected the Danmaku plugin and its original GUID")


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
    require(filename == f"{NAME}_{version}.zip", "ZIP filename and manifest version differ")
    return {key: meta[key] for key in PACKAGE_KEYS}, version


def asset_name(version, legacy):
    prefix = f"{NAME}_10.11" if legacy else NAME
    return f"{prefix}_{version}.zip"


def asset_url(repo, version, legacy=False):
    return f"https://github.com/{repo}/releases/download/v{version}/{asset_name(version, legacy)}"


def catalog_name(legacy):
    return "manifest-10.11.json" if legacy else "manifest.json"


def history(path, repo, legacy=False):
    if path is None:
        return {}
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    require(isinstance(data, list) and len(data) == 1, "Use the previous single-plugin manifest from this release line")
    identity(data[0])
    versions = data[0].get("versions")
    require(isinstance(versions, list) and versions, "Previous manifest has no versions")
    records = {}
    for row in versions:
        require(isinstance(row, dict) and all(isinstance(row.get(k), str) for k in VERSION_KEYS),
                "Incomplete previous version")
        version = row["version"]
        version_key(version)
        # The original public release targeted 12.4 before the 12.x ABI floor was lowered.
        abi = LEGACY_ABI if legacy else ABI
        original = not legacy and version == "0.3.0.0" and row["targetAbi"] == "12.4.0.0"
        require(row["targetAbi"] == abi or original, "Unexpected ABI in previous manifest")
        timestamp(row["timestamp"])
        require(version not in records, "Duplicate version in previous manifest")
        require(row["sourceUrl"] == asset_url(repo, version, legacy), "Unexpected release URL in previous manifest")
        require(re.fullmatch(r"[0-9a-fA-F]{32}", row["checksum"]), "Invalid previous ZIP checksum")
        records[version] = {k: row[k] for k in VERSION_KEYS}
    return records


def build(archive, repo, notes, output, previous=None, published=None, legacy=False):
    require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9_.-]+", repo)
            and repo.split("/")[1] not in (".", ".."), "Expected a GitHub owner/repository")
    blob = archive.read_bytes()
    abi = LEGACY_ABI if legacy else ABI
    info, version = package(blob, archive.name, abi)
    changes = notes.read_text(encoding="utf-8-sig").strip()
    require(changes, "Release notes are empty")
    records = history(previous, repo, legacy)
    # Jellyfin verifies the MD5 of the exact ZIP served by sourceUrl.
    checksum = hashlib.md5(blob, usedforsecurity=False).hexdigest()
    entry = dict(version=version, changelog=changes, targetAbi=abi, sourceUrl=asset_url(repo, version, legacy),
                 checksum=checksum, timestamp=timestamp(published))
    if version in records:
        old = records[version]
        require(old["checksum"].lower() == checksum and old["targetAbi"] == abi,
                "Version already published with a different ZIP or ABI")
        entry["timestamp"] = old["timestamp"]
    records[version] = entry
    versions = [records[v] for v in sorted(records, key=version_key, reverse=True)]
    output.mkdir(parents=True, exist_ok=True)
    target = output / asset_name(version, legacy)
    if target.exists():
        require(target.read_bytes() == blob, "Output already contains a different ZIP for this version")
    else:
        target.write_bytes(blob)
    digest = hashlib.sha256(blob).hexdigest()
    (output / (target.name + ".sha256")).write_text(f"{digest}  {target.name}\n", encoding="ascii", newline="\n")
    body = json.dumps([dict(info, versions=versions)], ensure_ascii=False, indent=2)
    (output / catalog_name(legacy)).write_text(body + "\n", encoding="utf-8", newline="\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--zip", dest="archive", required=True, type=Path)
    parser.add_argument("--repo", required=True, help="GitHub owner/repository")
    parser.add_argument("--notes", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--legacy", action="store_true", help="Publish the Jellyfin 10.11 package and manifest-10.11.json")
    parser.add_argument("--previous", type=Path, help="Previous manifest for the same Jellyfin series")
    parser.add_argument("--timestamp", dest="published", help="UTC timestamp, e.g. 2026-12-27T18:00:00Z")
    args = parser.parse_args()
    try:
        build(**vars(args))
    except (OSError, BadZipFile, ValueError) as error:
        parser.error(str(error))
    print(f"Generated {args.output / catalog_name(args.legacy)}")


if __name__ == "__main__":
    main()
