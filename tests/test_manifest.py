"""Regression checks for catalog publication, no network access required."""

import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tools import manifest


class ManifestTests(unittest.TestCase):
    repo = "Example/Jellyfin.Danmaku"
    release = "0.3.0.0"
    instant = "2026-12-27T18:00:00Z"

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.out = self.root / "assets"
        self.notes = self.root / "notes.md"
        self.notes.write_text("添加弹幕服务\n", encoding="utf-8")
        self.direct = self.out / "manifest.json"
        self.mirror = self.out / "manifest_cn.json"

    def archive(self, version=release, extra=None, dll=b"fixture", **fields):
        metadata = dict(guid=manifest.GUID, name="Danmaku", autoUpdate=True, targetAbi="12.4.0.0",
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

    def publish(self, archive, previous=None, stamp=instant):
        manifest.build(archive, self.repo, self.notes, self.out, previous, stamp)
        return json.loads(self.direct.read_text(encoding="utf-8"))

    def test_package_and_both_indexes(self):
        archive = self.archive()
        [plugin] = self.publish(archive)
        self.assertEqual(plugin["guid"], "6622d11b-15b9-4bef-aa3d-9f7bd500b62d")
        self.assertEqual(plugin["name"], "Danmaku")
        [version] = plugin["versions"]
        blob = archive.read_bytes()
        self.assertEqual(version, {
            "version": self.release, "timestamp": self.instant, "targetAbi": "12.4.0.0",
            "changelog": "添加弹幕服务", "checksum": hashlib.md5(blob, usedforsecurity=False).hexdigest(),
            "sourceUrl": "https://github.com/Example/Jellyfin.Danmaku/releases/download/v0.3.0.0/Danmaku_0.3.0.0.zip",
        })
        self.assertIn("在线弹幕", self.direct.read_text(encoding="utf-8"))
        self.assertEqual((self.out / archive.name).read_bytes(), blob)
        self.assertEqual((self.out / (archive.name + ".sha256")).read_bytes(),
                         f"{hashlib.sha256(blob).hexdigest()}  {archive.name}\n".encode())
        self.assertEqual(len(list(self.out.iterdir())), 4)

    def test_numeric_sort_and_mirrored_history(self):
        self.publish(self.archive("0.9.0.0"))
        [plugin] = self.publish(self.archive("0.10.0.0"), self.direct)
        self.assertEqual([row["version"] for row in plugin["versions"]], ["0.10.0.0", "0.9.0.0"])
        for version in plugin["versions"]:
            version["sourceUrl"] = "https://ghfast.top/" + version["sourceUrl"]
        self.assertEqual(json.loads(self.mirror.read_text(encoding="utf-8")), [plugin])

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

    def test_reject_invalid_history_and_mirror_as_input(self):
        archive = self.archive()
        data = self.publish(archive)
        previous = self.root / "previous.json"
        row = data[0]["versions"][0]
        for replacement in (dict(data[0], guid="other"), dict(data[0], versions=[row, row]),
                            dict(data[0], versions=[dict(row, sourceUrl=row["sourceUrl"].replace("Example/", "Other/"))]),
                            dict(data[0], versions=[dict(row, sourceUrl=row["sourceUrl"] + "/../../other.zip")]),
                            dict(data[0], versions=[dict(row, checksum="unknown")])):
            previous.write_text(json.dumps([replacement]), encoding="utf-8")
            with self.assertRaises(ValueError):
                self.publish(archive, previous)
        with self.assertRaises(ValueError):
            self.publish(archive, self.mirror)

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
