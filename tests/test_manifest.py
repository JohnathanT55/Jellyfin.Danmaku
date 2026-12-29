"""Regression checks for catalog publication, no network access required."""

import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tools import manifest


class ManifestTests(unittest.TestCase):
    repo = "Example/Jellyfin.Danmaku"
    release = "0.4.1.1"
    instant = "2026-12-27T18:00:00Z"

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.out = self.root / "assets"
        self.notes = self.root / "notes.md"
        self.notes.write_text("添加弹幕服务\n", encoding="utf-8")
        self.direct = self.out / "manifest.json"
        self.legacy = self.out / "manifest-10.11.json"
        self.preview = self.archive("0.4.1.0", targetAbi="10.11.0.0", dll=b"preview")

    def archive(self, version=release, extra=None, dll=b"fixture", **fields):
        metadata = dict(guid=manifest.GUID, name="MakuFlow", autoUpdate=True, targetAbi="12.0.0.0",
                        description="在线弹幕", category="General", owner="Example", overview="弹幕",
                        assemblies=[manifest.DLL], version=version)
        metadata.update(fields)
        archive = self.root / f"Danmaku_{version}.zip"
        with ZipFile(archive, "w") as z:
            z.writestr(manifest.DLL, dll)
            z.writestr("meta.json", json.dumps(metadata))
            if extra:
                z.writestr(extra, "unexpected")
        return archive

    def publish(self, archive, previous=None, stamp=instant, preview=None):
        manifest.build(archive, preview or self.preview, self.repo, self.notes, self.out, previous, stamp)
        self.assertEqual(self.direct.read_bytes(), self.legacy.read_bytes())
        return json.loads(self.direct.read_text(encoding="utf-8"))

    def test_cli_produces_one_plugin_with_two_distinct_downloads(self):
        archive = self.archive()
        subprocess.run([sys.executable, "-B", manifest.__file__, "--zip", str(archive),
                        "--legacy-zip", str(self.preview), "--repo", self.repo, "--output", str(self.out),
                        "--notes", str(self.notes), "--timestamp", self.instant], check=True, capture_output=True)
        self.assertEqual(self.direct.read_bytes(), self.legacy.read_bytes())
        [plugin] = json.loads(self.direct.read_text(encoding="utf-8"))
        self.assertEqual(plugin["guid"], "6622d11b-15b9-4bef-aa3d-9f7bd500b62d")
        self.assertEqual(plugin["name"], "MakuFlow")
        current, preview = plugin["versions"]
        for row, path, name, version, abi in [
            (current, archive, "Danmaku_0.4.1.1.zip", self.release, "12.0.0.0"),
            (preview, self.preview, "Danmaku_10.11_0.4.1.0.zip", "0.4.1.0", "10.11.0.0"),
        ]:
            blob = path.read_bytes()
            self.assertEqual(row, {
                "version": version, "timestamp": self.instant, "targetAbi": abi,
                "changelog": "添加弹幕服务", "checksum": hashlib.md5(blob, usedforsecurity=False).hexdigest(),
                "sourceUrl": f"https://github.com/{self.repo}/releases/download/v0.4.1/{name}",
            })
            self.assertEqual((self.out / name).read_bytes(), blob)
            self.assertEqual((self.out / (name + ".sha256")).read_bytes(),
                             f"{hashlib.sha256(blob).hexdigest()}  {name}\n".encode())
        self.assertEqual(len(list(self.out.iterdir())), 7)
        self.assertEqual(plugin["imageUrl"],
                         f"https://github.com/{self.repo}/releases/download/v0.4.1/makuflow-rooftop.jpg")
        self.assertEqual((self.out / "makuflow-rooftop.jpg").read_bytes(), manifest.COVER.read_bytes())
        self.assertTrue(all("imageUrl" not in row for row in plugin["versions"]))

    def test_migrate_primary_history_without_duplicate_version(self):
        previous = self.root / "previous.json"
        original = [dict(version=v, targetAbi=abi, timestamp=self.instant, changelog="发布",
                         checksum="a" * 32, sourceUrl=f"https://github.com/{self.repo}/releases/download/v{v}/Danmaku_{v}.zip")
                    for v, abi in [("0.4.0.0", "12.0.0.0"), ("0.3.0.0", "12.4.0.0")]]
        old = [dict(guid=manifest.GUID, name="Danmaku", versions=original)]
        previous.write_text(json.dumps(old), encoding="utf-8")
        [plugin] = self.publish(self.archive(), previous)
        self.assertEqual(plugin["versions"][2:], original)
        self.assertEqual(plugin["name"], "MakuFlow")
        original[0]["targetAbi"] = "10.11.0.0"
        previous.write_text(json.dumps(old), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "Unexpected ABI"):
            self.publish(self.archive(), previous)

    def test_repository_rename_preserves_builds_and_scopes_legacy_urls(self):
        self.repo = "JohnathanT55/Jellyfin.Danmaku"
        [old] = self.publish(self.archive())
        new = "JohnathanT55/MakuFlow"
        interim = self.root / "interim.json"
        interim.write_text(json.dumps([old]).replace("Jellyfin.Danmaku", "LiuMuDanmaku"), encoding="utf-8")
        self.assertEqual(manifest.history(interim, new), manifest.history(self.direct, new))
        with self.assertRaisesRegex(ValueError, "Unexpected release URL"):
            manifest.history(self.direct, "Other/MakuFlow")
        self.repo = new
        [plugin] = self.publish(self.archive("0.4.2.1"), self.direct,
                                preview=self.archive("0.4.2.0", targetAbi="10.11.0.0"))
        for row in old["versions"]:
            row["sourceUrl"] = row["sourceUrl"].replace("Jellyfin.Danmaku", "MakuFlow")
        self.assertEqual(plugin["versions"][2:], old["versions"])
        self.assertEqual(len(manifest.history(self.direct, new)), 4)
        for row, replacement in [(plugin["versions"][0], "JohnathanT55/Jellyfin.Danmaku"),
                                 (plugin["versions"][1], "JohnathanT55/LiuMuDanmaku"),
                                 (plugin["versions"][2], "Other/Jellyfin.Danmaku")]:
            url = row["sourceUrl"]
            row["sourceUrl"] = url.replace(new, replacement)
            self.direct.write_text(json.dumps([plugin]), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Unexpected release URL"):
                manifest.history(self.direct, new)
            row["sourceUrl"] = url

    def test_numeric_sort_and_no_downgrade(self):
        for v, previous in [("0.9.0", None), ("0.10.0", self.legacy)]:
            [plugin] = self.publish(self.archive(v + ".1"), previous,
                                    preview=self.archive(v + ".0", targetAbi="10.11.0.0"))
        self.assertEqual([row["version"] for row in plugin["versions"]],
                         ["0.10.0.1", "0.10.0.0", "0.9.0.1", "0.9.0.0"])
        with self.assertRaisesRegex(ValueError, "older release"):
            self.publish(self.archive(), self.direct)

    def test_reject_mismatched_builds_before_writing(self):
        for version, abi in [("0.4.2.0", "10.11.0.0"), ("0.4.1.2", "10.11.0.0"), ("0.4.2.0", "12.0.0.0")]:
            with self.subTest(version=version, abi=abi), self.assertRaises(ValueError):
                self.publish(self.archive(), preview=self.archive(version, targetAbi=abi))
        self.assertFalse(self.out.exists())

    def test_rebuild_requires_identical_zip_preserves_timestamp(self):
        archive = self.archive()
        initial = self.publish(archive)
        self.assertEqual(self.publish(archive, self.direct, "2027-01-01T00:00:00Z"), initial)
        with self.assertRaisesRegex(ValueError, "already published"):
            self.publish(self.archive(dll=b"different"), self.direct)
        with self.assertRaisesRegex(ValueError, "already published"):
            self.publish(archive, self.direct, preview=self.archive("0.4.1.0", dll=b"new", targetAbi="10.11.0.0"))
        self.assertEqual(json.loads(self.direct.read_text(encoding="utf-8")), initial)

    def test_reject_unusable_packages(self):
        for changes in ({"extra": "private.txt"}, {"dll": b""}, {"version": "1.2.3"}, {"version": "00.3.0.0"},
                        {"guid": "other"}, {"name": "Danmu"}, {"name": "Danmaku"}, {"autoUpdate": False}, {"autoUpdate": "true"},
                        {"targetAbi": "10.11.0.0"}, {"assemblies": ["other.dll"]}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.publish(self.archive(**changes))
        with self.assertRaises(ValueError):
            self.publish(self.archive().rename(self.root / "other.zip"))
        self.assertFalse(self.out.exists())

    def test_reject_invalid_history(self):
        archive = self.archive()
        data = self.publish(archive)
        previous = self.root / "previous.json"
        row = data[0]["versions"][0]
        for replacement in (dict(data[0], name="Other"), dict(data[0], guid="other"), dict(data[0], versions=[row]), dict(data[0], versions=[row, row]),
                            dict(data[0], versions=[dict(row, sourceUrl=row["sourceUrl"].replace("Example/", "Other/"))]),
                            dict(data[0], versions=[dict(row, sourceUrl=row["sourceUrl"] + "/../../other.zip")]),
                            dict(data[0], versions=[dict(row, targetAbi="12.4.0.0")]),
                            dict(data[0], versions=[dict(row, checksum="unknown")])):
            previous.write_text(json.dumps([replacement]), encoding="utf-8")
            with self.assertRaises(ValueError):
                self.publish(archive, previous)

    def test_repo_and_time_validation(self):
        archive = self.archive()
        for bad in ("../repo", "Example/..", "a/b/c", "https://elsewhere"):
            with self.subTest(repo=bad), self.assertRaises(ValueError):
                manifest.build(archive, self.preview, bad, self.notes, self.out)
        with self.assertRaises(ValueError):
            self.publish(archive, stamp="2026-12-27T18:00:00")
        self.assertTrue(self.publish(archive, stamp=None)[0]["versions"][0]["timestamp"].endswith("Z"))


if __name__ == "__main__":
    unittest.main()
