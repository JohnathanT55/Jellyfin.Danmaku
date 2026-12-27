"""Inspect published Jellyfin Web assets without running or installing Jellyfin.

    python -B tools/check_web_compat.py
    python -B tools/check_web_compat.py --offline
    python -B tools/check_web_compat.py 10.11.0 10.11.1 12.4 --refresh

BUNDLE reads six files from the official portable ZIP using HTTP byte ranges.
SOURCE checks the matching Web and API client tags for older archived patches.
This detects structural changes, not runtime support or .NET ABI compatibility.
"""

import argparse
from concurrent.futures import ThreadPoolExecutor
from html.parser import HTMLParser
import io
import json
from pathlib import Path
import re
from urllib.request import Request, urlopen
from zipfile import BadZipFile, ZipFile

DEFAULT = [f"10.11.{v}" for v in range(12)] + [f"12.{v}" for v in range(5)]
CACHE = Path(__file__).resolve().parents[1] / ".artifacts" / "web-compat"
LIMIT = 2 * 1024 * 1024
RAW = "https://raw.githubusercontent.com/jellyfin"
ASSETS = {
    "html": "index.html",
    "config": "config.json",
    "main": "main.jellyfin.bundle.js",
    "api": "node_modules.jellyfin-apiclient.bundle.js",
    "video": "htmlVideoPlayer-plugin.*.chunk.js",
    "controls": "playback-video-index-html.*.chunk.js",
}


def download(url, span=None):
    headers = {"Accept-Encoding": "identity"}
    if span:
        headers["Range"] = f"bytes={span}"
    with urlopen(Request(url, headers=headers), timeout=25) as response:
        if span and response.status != 206:
            raise ValueError("server does not support byte ranges")
        data = response.read(LIMIT + 1)
        if len(data) > LIMIT:
            raise ValueError("response too large")
        if span:
            match = re.fullmatch(r"bytes (\d+)-(\d+)/(\d+)", response.headers.get("Content-Range", ""))
            if not match or int(match[2]) - int(match[1]) + 1 != len(data):
                raise ValueError("invalid Content-Range")
            start, end, size = map(int, match.groups())
            if span not in (f"{start}-{end}", f"-{len(data)}") or (span.startswith("-") and end != size - 1):
                raise ValueError("unexpected byte range")
            return data, size
        return data.decode("utf-8-sig")


class PortableZip(io.RawIOBase):
    """Read just the ZIP directory and requested members. Never extract or execute files."""

    def __init__(self, version):
        self.url = (f"https://repo.jellyfin.org/files/server/portable/stable/v{version}"
                    f"/any/jellyfin_{version}.zip")
        self.block, self.size = download(self.url, "-524288")
        self.start = self.size - len(self.block)
        self.pos = 0
        self.sizes = {}

    def seekable(self):
        return True

    def tell(self):
        return self.pos

    def seek(self, offset, whence=0):
        self.pos = (0, self.pos, self.size)[whence] + offset
        if not 0 <= self.pos <= self.size:
            raise ValueError("invalid ZIP offset")
        return self.pos

    def read(self, n=-1):
        end = self.size if n < 0 else min(self.pos + n, self.size)
        if end == self.pos:
            return b""
        if end - self.pos > LIMIT:
            raise ValueError("unexpected ZIP read")
        if self.pos < self.start or end > self.start + len(self.block):
            # ZipFile reads the member header before its data. Fetch both at once.
            last = min(self.size, max(end, self.pos + self.sizes.get(self.pos, 0) + 1024))
            self.block, size = download(self.url, f"{self.pos}-{last - 1}")
            if size != self.size:
                raise ValueError("archive changed during read")
            self.start = self.pos
        data = self.block[self.pos - self.start:end - self.start]
        self.pos = end
        return data


def bundle(version):
    assets = {}
    with PortableZip(version) as remote, ZipFile(remote) as archive:
        files = archive.infolist()
        for key, pattern in ASSETS.items():
            regex = r"jellyfin/jellyfin-web/" + re.escape(pattern).replace(r"\*", r"[^/]+")
            matches = [f for f in files if re.fullmatch(regex, f.filename)]
            if len(matches) != 1:
                raise ValueError(f"expected one {pattern}, got {len(matches)}")
            f = matches[0]
            if max(f.file_size, f.compress_size) > LIMIT:
                raise ValueError(f"oversized {key}")
            remote.sizes[f.header_offset] = f.compress_size
            assets[key] = archive.read(f).decode("utf-8-sig")
    return assets


def source(version):
    paths = {
        "webpack": "webpack.common.js",
        "config": "src/config.json",
        "entry": "src/index.jsx",
        "settings": "src/scripts/settings/webSettings.js",
        "factory": "src/components/pluginManager.js",
        "playback": "src/components/playback/playbackmanager.js",
        "connections": "src/lib/jellyfin-apiclient/ServerConnections.js",
        "controls": "src/controllers/playback/video/index.html",
        "video": "src/plugins/htmlVideoPlayer/plugin.js",
        "package": "package.json",
    }
    with ThreadPoolExecutor(4) as pool:
        urls = [f"{RAW}/jellyfin-web/v{version}/{path}" for path in paths.values()]
        result = dict(zip(paths, pool.map(download, urls)))
    client = json.loads(result["package"])["dependencies"]["jellyfin-apiclient"]
    if not re.fullmatch(r"\d+\.\d+\.\d+", client):
        raise ValueError("unrecognized client version")
    result["api"] = download(f"{RAW}/jellyfin-apiclient-javascript/v{client}/src/apiClient.js")
    return result


class Entry(HTMLParser):
    def __init__(self):
        super().__init__()
        self.main = []

    def handle_starttag(self, tag, attrs):
        if tag == "script":
            props = dict(attrs)
            if (props.get("src") or "").split("?")[0].split("/")[-1] == "main.jellyfin.bundle.js":
                self.main.append("defer" in props and "async" not in props)


def check(data, kind):
    """Return missing hooks used by WebBridge.cs, start.js, bridge.js and settings.js."""
    missing = []
    plugins = json.loads(data["config"]).get("plugins")
    if not isinstance(plugins, list) or "htmlVideoPlayer/plugin" not in plugins:
        missing.append("config.plugins")
    if kind == "BUNDLE":
        page = Entry()
        page.feed(data["html"])
        if page.main != [True]:
            missing.append("deferred main bundle")
        loader = factory = player = connections = data["main"]
    else:
        if not all(name in data["webpack"] for name in ("main.jellyfin", "[name].bundle.js", "index.html")):
            missing.append("webpack entry")
        loader = data["entry"] + data["settings"]
        factory, player, connections = data["factory"], data["playback"], data["connections"]
    for text, names in [
        (loader, ["config.json", ".plugins", ".loadPlugin("]),
        (factory, ["window[", " in window"]),
        (player, ["NowPlayingItem", "isPlayingLocally", "getCurrentPlayer", "getPlayerState"]),
        (connections, ["window.ApiClient", "getApiClient", "currentApiClient", "localusersignedout"]),
        (data["api"], ["setRequestHeaders", "getUrl"]),
        (data["video"], ["videoPlayerContainer", "htmlvideoplayer", "<video class="]),
        (data["controls"], ["btnVideoOsdSettings"]),
    ]:
        missing.extend(key for key in names if key not in text)
    if not re.search(r"""(?:\bid\s*=\s*|["']id["'],\s*)["']htmlvideoplayer["']""", data["video"]):
        missing.append("htmlvideoplayer ID")
    # Verify dependency injection as one object and the payload shapes, not just event names.
    if not re.search(r"new\s+[\w$]+\(\{[^{}]*\bevents:[^{}]*\bplaybackManager\b[^{}]*\bServerConnections\b", factory):
        missing.append("factory dependencies")
    if not re.search(r"""\.trigger\(\w+,\s*['"]playbackstart['"],\s*\[[\w$]+,\s*[\w$]+\]""", player):
        missing.append("playbackstart(player,state)")
    if not re.search(r"""\.trigger\(\w+,\s*['"]playbackstop['"],\s*\[\{\s*player:\s*[\w$]+,\s*state:\s*[\w$]+""", player):
        missing.append("playbackstop({player,state})")
    return missing


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("versions", nargs="*", default=DEFAULT)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--refresh", action="store_true", help="replace local snapshots")
    mode.add_argument("--offline", action="store_true", help="require previously fetched snapshots")
    args = parser.parse_args()
    passed = True
    for version in args.versions:
        if not re.fullmatch(r"\d+\.\d+(?:\.\d+)?", version):
            parser.error("expected a version such as 12.4 or 10.11.11")
        old = version.startswith("10.11.") and int(version.split(".")[-1]) < 11
        kind = "SOURCE" if old else "BUNDLE"
        cache = CACHE / f"{version}-{kind}.json"
        try:
            if args.offline or (cache.exists() and not args.refresh):
                data = json.loads(cache.read_text(encoding="utf-8"))
            else:
                data = source(version) if old else bundle(version)
                CACHE.mkdir(parents=True, exist_ok=True)
                cache.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
            missing = check(data, kind)
            print(version, kind, "MISSING " + ", ".join(missing) if missing else "OK", flush=True)
            passed &= not missing
        except (OSError, BadZipFile, ValueError, KeyError, TypeError) as error:
            print(version, kind, "ERROR", error, flush=True)
            passed = False
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
