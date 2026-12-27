"""Network-free regression checks for the Jellyfin Web compatibility probe."""

import io
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
from zipfile import ZipFile, ZIP_DEFLATED

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tools import check_web_compat as compat


class WebCompatibilityTests(unittest.TestCase):
    def setUp(self):
        self.assets = {
            "html": '<script defer="defer" src="main.jellyfin.bundle.js?123"></script>',
            "config": json.dumps({"plugins": ["htmlVideoPlayer/plugin"]}),
            "main": (
                'fetch("config.json"); c.plugins.map(p => manager.loadPlugin(p));'
                'if (name in window) {window[name]();'
                'new P({events:e,playbackManager:p,ServerConnections:s});}'
                'const state = p.getPlayerState(p.getCurrentPlayer());'
                'if(p.isPlayingLocally() && state.NowPlayingItem) e.trigger(p,"playbackstart",[v,state]);'
                'e.trigger(p,"playbackstop",[{player:v,state:state}]);'
                'window.ApiClient=s.getApiClient() || s.currentApiClient(); e.on(s,"localusersignedout",f);'
            ),
            "api": 'client.setRequestHeaders(headers);client.getUrl(path);',
            "video": 'id = "htmlvideoplayer"; const html = \'<div class="videoPlayerContainer"><video class="htmlvideoplayer">\';',
            "controls": '<button class="btnVideoOsdSettings"></button>',
        }

    def test_range_reader_and_static_contracts(self):
        memory = io.BytesIO()
        with ZipFile(memory, "w") as archive:
            archive.writestr("unrelated.dll", b"\0" * 900000)
            for key, name in compat.ASSETS.items():
                path = "jellyfin/jellyfin-web/" + name.replace("*", "abcd")
                archive.writestr(path, self.assets[key], compress_type=ZIP_DEFLATED)
            archive.writestr("other.dll", b"\0" * 900000)
        data = memory.getvalue()

        def fetch(url, span):
            self.assertTrue(url.startswith("https://repo.jellyfin.org/"))
            if span.startswith("-"):
                return data[int(span):], len(data)
            start, end = map(int, span.split("-"))
            self.assertLess(end - start, 4096)
            return data[start:end + 1], len(data)

        with patch.object(compat, "download", side_effect=fetch):
            assets = compat.bundle("12.4")
        self.assertEqual(assets, self.assets)
        self.assertEqual(compat.check(assets, "BUNDLE"), [])

    def test_changes_to_player_hooks_are_reported(self):
        for key, before, after in [
            ("html", "defer", "async"),
            ("config", "htmlVideoPlayer/plugin", "other"),
            ("main", "ServerConnections:s", "unrelated:s"),
            ("main", "[v,state]", "[state]"),
            ("main", "player:v", "source:v"),
            ("api", "setRequestHeaders", "setHeaders"),
            ("video", 'id = "htmlvideoplayer"', 'id = "other"'),
            ("controls", "btnVideoOsdSettings", "other"),
        ]:
            with self.subTest(key=key, hook=before):
                updated = {**self.assets, key: self.assets[key].replace(before, after)}
                self.assertTrue(compat.check(updated, "BUNDLE"))


if __name__ == "__main__":
    unittest.main()
