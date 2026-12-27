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
    release = "0.4.0.0"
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

    def archive(self, version=release, extra=None, dll=b"fixture", **fields):
        metadata = dict(guid=manifest.GUID, name="Danmaku", autoUpdate=True, targetAbi="12.0.0.0",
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

    def publish(self, archive, previous=None, stamp=instant, legacy=False):
        manifest.build(archive, self.repo, self.notes, self.out, previous, stamp, legacy=legacy)
        path = self.legacy if legacy else self.direct
        return json.loads(path.read_text(encoding="utf-8"))

    def test_default_package_and_index(self):
        archive = self.archive()
        [plugin] = self.publish(archive)
        self.assertEqual(plugin["guid"], "6622d11b-15b9-4bef-aa3d-9f7bd500b62d")
        self.assertEqual(plugin["name"], "Danmaku")
        [version] = plugin["versions"]
        blob = archive.read_bytes()
        self.assertEqual(version, {
            "version": self.release, "timestamp": self.instant, "targetAbi": "12.0.0.0",
            "changelog": "添加弹幕服务", "checksum": hashlib.md5(blob, usedforsecurity=False).hexdigest(),
            "sourceUrl": "https://github.com/Example/Jellyfin.Danmaku/releases/download/v0.4.0.0/Danmaku_0.4.0.0.zip",
        })
        self.assertIn("在线弹幕", self.direct.read_text(encoding="utf-8"))
        self.assertEqual((self.out / archive.name).read_bytes(), blob)
        self.assertEqual((self.out / (archive.name + ".sha256")).read_bytes(),
                         f"{hashlib.sha256(blob).hexdigest()}  {archive.name}\n".encode())
        self.assertEqual(len(list(self.out.iterdir())), 3)

    def test_both_cli_releases_share_output_without_collisions(self):
        def run(archive, *args):
            subprocess.run([sys.executable, "-B", manifest.__file__, "--zip", str(archive),
                            "--repo", self.repo, "--output", str(self.out), "--notes", str(self.notes),
                            "--timestamp", self.instant, *args], check=True, capture_output=True)

        run(self.archive())
        primary = {p.name: p.read_bytes() for p in self.out.iterdir()}
        legacy_root = self.root / "legacy"
        legacy_root.mkdir()
        archive = self.archive(targetAbi="10.11.0.0", dll=b"legacy")
        archive = archive.rename(legacy_root / archive.name)
        run(archive, "--legacy")
        self.assertEqual(primary, {name: (self.out / name).read_bytes() for name in primary})
        self.assertEqual(len(list(self.out.iterdir())), 6)
        [plugin] = json.loads(self.legacy.read_text(encoding="utf-8"))
        [version] = plugin["versions"]
        blob = archive.read_bytes()
        name = "Danmaku_10.11_0.4.0.0.zip"
        self.assertEqual(version["targetAbi"], "10.11.0.0")
        self.assertEqual(version["sourceUrl"],
                         f"https://github.com/{self.repo}/releases/download/v{self.release}/{name}")
        self.assertEqual(version["checksum"], hashlib.md5(blob, usedforsecurity=False).hexdigest())
        self.assertEqual((self.out / name).read_bytes(), blob)
        self.assertEqual((self.out / (name + ".sha256")).read_bytes(),
                         f"{hashlib.sha256(blob).hexdigest()}  {name}\n".encode())

    def test_upgrade_from_original_release_preserves_abi(self):
        previous = self.root / "previous.json"
        original = {"version": "0.3.0.0", "targetAbi": "12.4.0.0", "timestamp": self.instant,
                    "changelog": "首次发布", "checksum": "a" * 32,
                    "sourceUrl": f"https://github.com/{self.repo}/releases/download/v0.3.0.0/Danmaku_0.3.0.0.zip"}
        previous.write_text(json.dumps([dict(guid=manifest.GUID, name=manifest.NAME, versions=[original])]),
                            encoding="utf-8")
        [plugin] = self.publish(self.archive(), previous)
        current, old = plugin["versions"]
        self.assertEqual(current["targetAbi"], "12.0.0.0")
        self.assertEqual(old, original)
        with self.assertRaisesRegex(ValueError, "Unexpected ABI"):
            self.publish(self.archive(targetAbi="10.11.0.0"), previous, legacy=True)

    def test_numeric_sort_and_independent_history(self):
        for legacy, abi, previous in ((False, "12.0.0.0", self.direct), (True, "10.11.0.0", self.legacy)):
            with self.subTest(legacy=legacy):
                self.publish(self.archive("0.9.0.0", targetAbi=abi), legacy=legacy)
                [plugin] = self.publish(self.archive("0.10.0.0", targetAbi=abi), previous, legacy=legacy)
                self.assertEqual([row["version"] for row in plugin["versions"]], ["0.10.0.0", "0.9.0.0"])
                self.assertTrue(all(row["targetAbi"] == abi for row in plugin["versions"]))

    def test_reject_cross_line_packages_and_history(self):
        with self.assertRaisesRegex(ValueError, "assembly or ABI"):
            self.publish(self.archive(), legacy=True)
        self.publish(self.archive())
        self.publish(self.archive(targetAbi="10.11.0.0"), legacy=True)
        for legacy, abi, other in ((False, "12.0.0.0", self.legacy), (True, "10.11.0.0", self.direct)):
            with self.subTest(legacy=legacy):
                archive = self.archive("0.5.0.0", targetAbi=abi)
                with self.assertRaisesRegex(ValueError, "Unexpected ABI"):
                    self.publish(archive, other, legacy=legacy)
                data = json.loads(other.read_text(encoding="utf-8"))
                data[0]["versions"][0]["targetAbi"] = abi
                forged = self.root / "forged.json"
                forged.write_text(json.dumps(data), encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "Unexpected release URL"):
                    self.publish(archive, forged, legacy=legacy)

    def test_rebuild_requires_identical_zip_preserves_timestamp(self):
        archive = self.archive()
        initial = self.publish(archive)
        self.assertEqual(self.publish(archive, self.direct, "2027-01-01T00:00:00Z"), initial)
        with self.assertRaisesRegex(ValueError, "already published"):
            self.publish(self.archive(dll=b"different"), self.direct)
        self.assertEqual(json.loads(self.direct.read_text(encoding="utf-8")), initial)

    def test_reject_unusable_packages(self):
        for changes in ({"extra": "private.txt"}, {"dll": b""}, {"version": "1.2.3"}, {"version": "00.3.0.0"},
                        {"guid": "other"}, {"name": "Danmu"}, {"autoUpdate": False}, {"autoUpdate": "true"},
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
        for replacement in (dict(data[0], guid="other"), dict(data[0], versions=[row, row]),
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
                manifest.build(archive, bad, self.notes, self.out)
        with self.assertRaises(ValueError):
            self.publish(archive, stamp="2026-12-27T18:00:00")
        self.assertTrue(self.publish(archive, stamp=None)[0]["versions"][0]["timestamp"].endswith("Z"))


if __name__ == "__main__":
    unittest.main()
