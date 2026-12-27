"""Read-only checks against a configured Jellyfin. No server or provider secrets in output."""
import argparse
import ipaddress
import json
import math
import os
import sys
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
from uuid import UUID

ROOT = Path(__file__).resolve().parents[1]


def ensure(condition, message):
    if not condition:
        raise RuntimeError(message)


def options():
    pairs = {}
    path = ROOT / ".env"
    if path.is_file():
        for row in path.read_text(encoding="utf-8-sig").splitlines():
            if row.lstrip().startswith("#") or "=" not in row:
                continue
            key, value = row.split("=", 1)
            if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
                value = value[1:-1]
            pairs[key.strip().lower()] = value
    for name in ("JELLYFIN_URL", "JELLYFIN_PUBLIC_URL", "JELLYFIN_USERNAME", "JELLYFIN_PASSWORD",
                 "JELLYFIN_TEST_ITEM", "JELLYFIN_SERVER_ID"):
        if os.getenv(name):
            pairs[name.lower()] = os.environ[name]
    return pairs


def origin(value):
    u = urlsplit(value)
    ensure(u.scheme in ("http", "https") and u.hostname and not (u.query or u.fragment or u.username
           or u.password or "@" in u.netloc or "\\" in value or any(c.isspace() for c in value)),
           "Supply a Jellyfin base URL without credentials, query or fragment")
    if u.scheme == "http":
        try:
            ip = ipaddress.ip_address(u.hostname)
            local = ip.is_loopback or (not ip.is_unspecified and ip.is_private)
        except ValueError:
            local = u.hostname == "localhost" or u.hostname.endswith((".local", ".lan"))
        ensure(local, "Use HTTPS for remote Jellyfin connections")
    return value.rstrip("/")


class Direct(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class Client:
    def __init__(self, location):
        self.base = origin(location)
        self.token = ""
        self.http = build_opener(ProxyHandler({}), Direct())

    def request(self, route, method="GET", body=None, *, anonymous=False, expected=200, raw=False):
        headers = {"Accept": "*/*", "Content-Type": "application/json"}
        if not anonymous:
            auth = 'MediaBrowser Client="Danmaku acceptance", Device="Plugin tests", DeviceId="JfDanmakuLocalQa01", Version="0.1.0"'
            if self.token:
                auth += ', Token="' + self.token + '"'
            headers["Authorization"] = auth
        data = None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8")
        request = Request(self.base + "/" + route, data=data, headers=headers, method=method)
        try:
            reply = self.http.open(request, timeout=60)
        except HTTPError as e:
            reply = e
        with reply:
            ensure(reply.status == expected, f"{method} {route.split('/')[0]} expected HTTP {expected}, got {reply.status}")
            if expected != 200:
                return None
            if route.startswith("Danmaku/") and not anonymous:
                ensure("no-store" in reply.headers.get("Cache-Control", "").lower(), "Expected no-store")
            content = reply.read()
            if raw:
                return content
            return json.loads(content.decode("utf-8-sig"))

    def sign_in(self, config):
        name = config.get("jellyfin_username") or config.get("account")
        password = config.get("jellyfin_password") or config.get("password")
        ensure(name and password, "Set Jellyfin credentials in the ignored .env or environment")
        data = self.request("Users/AuthenticateByName", "POST", {"Username": name, "Pw": password})
        self.token = data["AccessToken"]
        return data["User"]["Policy"]["IsAdministrator"]

    def sign_out(self):
        if self.token:
            self.request("Sessions/Logout", "POST", expected=204)
            self.token = ""


def comments(result, minimum):
    lines = result["lines"]
    ensure(len(lines) >= minimum, "Too few playable comments")
    prev = 0
    for line in lines:
        ensure(set(line) == {"time", "mode", "color", "text", "origin"} and line["origin"] in (1, 2, 4, 8),
               "Unexpected comment metadata or origin")
        t = line["time"]
        ensure(math.isfinite(t) and prev <= t <= 604800 and line["text"].strip()
               and 1 <= line["mode"] <= 6 and 0 <= line["color"] <= 16777215, "Invalid comment")
        prev = t
    stats = result.get("stats")
    if stats:
        omitted = sum(stats[k] for k in ("empty", "unsupported", "invalidTime", "invalidFormat"))
        ensure(stats["received"] == len(lines) + omitted, "Filtering counters do not reconcile")
    print("comments", result["status"], len(lines))


def main():
    cfg = options()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default=cfg.get("jellyfin_url"))
    parser.add_argument("--item", default=cfg.get("jellyfin_test_item"), help="Jellyfin Episode/Movie ID")
    parser.add_argument("--minimum", type=int, default=1)
    parser.add_argument("--all-sources", action="store_true", help="Also fetch explicitly bound alternate sources")
    parser.add_argument("--auto-check", action="store_true", help="Admin only. Check automatic matching without changing the binding.")
    parser.add_argument("--roundtrip", action="store_true", help="Compare verified bindings with a new preview entirely in memory.")
    parser.add_argument("--preview", type=Path, help="Admin only. Validate private import without applying it.")
    parser.add_argument("--probe", action="store_true", help="Admin only. Explicitly test enabled upstreams, including manual ones.")
    args = parser.parse_args()
    ensure(args.url and args.minimum >= 0, "Specify --url or JELLYFIN_URL, and a nonnegative minimum")
    client = Client(args.url)
    get = client.request
    public = get("System/Info/Public", anonymous=True)
    if cfg.get("jellyfin_server_id"):
        ensure(public["Id"].lower() == cfg["jellyfin_server_id"].lower(), "Server identity mismatch")
    print("Jellyfin", public["Version"])
    item = UUID(args.item).hex if args.item else ""
    for endpoint in ["Me", "Admin", "Admin/Bindings/Export", "Chinese/simplified", "Chinese/traditional"] + ([f"Items/{item}/Comments"] if item else []):
        get("Danmaku/" + endpoint, anonymous=True, expected=401)
    html = get("web/index.html", anonymous=True, raw=True)
    ensure(html.count(b"data-jf-danmaku") == 1 and b"ede.user.js" not in html and b"ede.local.user.js" not in html,
           "Expected exactly one Web bridge and no legacy script")
    ensure(get("web/config.json", anonymous=True)["plugins"].count("JfDanmakuFactoryV1") == 1,
           "Unexpected plugin factory count")
    ensure(b"JfDanmakuFactoryV1" in get("Danmaku/start.js", anonymous=True, raw=True), "Web factory missing")
    ensure(b"jf.danmaku.web.mount.v1" in get("Danmaku/bridge.js", anonymous=True, raw=True), "Bridge script missing")
    try:
        admin = client.sign_in(cfg)
        me = get("Danmaku/Me")
        ensure(me["admin"] == admin and me["allowed"] and me["web"] == "ready", "Account not ready")
        ensure(all(set(p) == {"id", "name"} for p in me["providers"]), "Client received extra upstream fields")
        ensure("canDirectBili" not in me, "Obsolete per-role BV capability")
        ensure(not ({"users", "options", "address", "token", "secret"} & me.keys()), "Admin data in player response")
        print("Danmaku", me["version"], "admin" if admin else "member", me["web"])
        if admin:
            dashboard = get("Danmaku/Admin")
            ensure(not dashboard["fault"] and dashboard["count"] == sum(dashboard["states"].values()), "Storage problem")
            ensure(all("token" not in p and "secret" not in p for p in dashboard["providers"]), "Secret in admin response")
            primary = next(p for p in dashboard["providers"] if p["id"] == dashboard["options"]["primary"])
            ensure("requireTmm" not in dashboard["options"] and "excludeExtras" not in dashboard["options"],
                   "Obsolete metadata filtering enabled")
            ensure("users" not in dashboard and not ({"allUsers", "users", "allowDirectBili"} & dashboard["options"].keys()),
                   "Obsolete account sharing options")
            ensure(me["canSearch"] == dashboard["options"]["allowUserSearch"] and
                   me["canReadXml"] == dashboard["options"]["allowLocalXml"], "Global player settings differ")
            ensure(dashboard["seasonCount"] >= 0, "Missing season settings")
            print("records", dashboard["count"], dashboard["states"], "primary", primary["kind"],
                  "libraries", len(dashboard["options"]["libraries"]))
            if args.probe:
                for p in dashboard["providers"]:
                    if p["enabled"]:
                        payload = {k: v for k, v in p.items() if k != "hasToken"}
                        ensure(get("Danmaku/Admin/Providers/Test", "POST", payload)["ok"], "Probe failed")
                        print("probe", p["kind"], "OK")
            if args.roundtrip:
                data = get("Danmaku/Admin/Bindings/Export")
                ensure(all(set(p) == {"id", "name", "kind"} for p in data["providers"]), "Sensitive export fields")
                rows = data["items"]
                ensure(data["revision"] == dashboard["bindingRevision"], "Bindings changed, retry")
                ensure(not data["skipped"] and len(rows) == dashboard["count"], "Export has missing or changed media")
                for offset in range(0, len(rows), 2000):
                    part = rows[offset:offset+2000]
                    result = get("Danmaku/Admin/Bindings/Preview", "POST",
                                 {"revision": data["revision"], "items": part})
                    ensure(result["unchanged"] == len(part) and not result["skipped"] and result["count"] == 0,
                           "Export differs from preview")
                print("roundtrip", len(rows), "unchanged")
            if args.preview:
                rows = json.loads(args.preview.read_text(encoding="utf-8-sig"))["items"]
                result = get("Danmaku/Admin/Bindings/Preview", "POST",
                             {"revision": dashboard["bindingRevision"], "items": rows})
                print("preview", "new", result["count"], "unchanged", result["unchanged"], "skipped", len(result["skipped"]))
                ensure(not result["skipped"] and result["unchanged"] + result["count"] == len(rows), "Review conflicts")
        else:
            get("Danmaku/Admin", expected=403)
            get("Danmaku/Admin/Bindings/Export", expected=403)
            ensure(not (args.probe or args.preview or args.roundtrip or args.auto_check), "Admin required for probe, export and preview")
        if args.auto_check:
            ensure(item, "An item ID is required for an automatic match check")
            decision = get(f"Danmaku/Admin/Items/{item}/AutoMatch")
            metadata = get(f"Danmaku/Admin/Items/{item}")
            if decision["status"] in ("matched", "season-matched"):
                ensure(decision["episodeId"] and decision["provider"], "Match without provider or episode")
                ensure((decision["status"] == "season-matched") == bool(metadata["rule"]), "Wrong rule priority")
            elif decision["status"] == "season-unavailable":
                ensure(metadata["rule"] and not decision["episodeId"], "Unavailable season used another source")
            else:
                ensure(not decision["episodeId"], "Unexpected automatic selection")
            print("automatic", decision["status"], "existing", decision["existing"], "same", decision["same"])
        if item:
            prefix = f"Danmaku/Items/{item}/"
            details = get(prefix + "Sources")
            choices = details.get("sources") or []
            ensure(all(set(s) <= {"index", "name", "title"} for s in choices), "Unexpected source details")
            for i in range(max(1, len(choices)) if args.all_sources else 1):
                comments(get(prefix + f"Comments?index={i}&mediaSourceId={item}"), args.minimum)
            if admin:
                metadata = get("Danmaku/Admin/Items/" + item)
                ensure(UUID(metadata["media"]["itemId"]).hex == item, "Wrong media record")
                if metadata["binding"]:
                    state = "paused" if metadata["binding"].get("paused") else metadata["binding"]["state"]
                    ensure(details["state"] == state, "Media changed")
    finally:
        client.sign_out()
    print("PASS (logged out)")


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as exc:
        sys.exit("FAIL: " + str(exc))
    except Exception as exc:
        sys.exit("FAIL: " + type(exc).__name__)
