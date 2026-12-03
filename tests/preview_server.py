#!/usr/bin/env python3
"""LOCAL TEST FIXTURE only; stdlib HTTP + installed Lua, no device access.

Run: python3 tests/preview_server.py [--port 18096] (0 selects a random port).
Test: python3 tests/preview_server.py --smoke
GET /fixture?state=empty|populated|error; GET /fixture/stats for request counts.
POST APIs require form token=fixture-token. All writes are inert successes.
"""
import argparse
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
from pathlib import Path
import re
import shutil
import subprocess
import threading
from urllib.error import HTTPError
from urllib.parse import parse_qs, unquote, urlsplit
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
BASE = "/cgi-bin/luci/admin/services/mynet/"
MARK = "LOCAL TEST FIXTURE"
TOKEN = "fixture-token"  # GUARD-OK public local fixture value, never a credential.
STATES = {"empty", "populated", "error"}
LOG = MARK + ': simulated log <tag> & "quoted"\n' + MARK + ': no service was started\n'
WRITE_APIS = {"node_save_conf", "node_config", "node_save_key", "node_gen_key",
              "os_route_add", "os_route_del"}


def peers(state):
    endpoints, nodes = [], []
    if state != "empty":
        for nid, ip, status in [("1002", "10.254.0.2", "Direct"),
                                ("1003", "10.254.0.3", "Offline")]:
            nodes.append(dict(node_id=nid, tun_ipv4=ip, conn_status=status,
                              wan_ipv4="192.0.2.2:9001", wan_ipv6="[2001:db8::2]:9001",
                              avail_addrs=2, latency_ms=12 if status == "Direct" else None,
                              in_bytes=4096, out_bytes=2048))
            endpoints.append(dict(nodes[-1], virtual_ip=ip,
                                  lan_subnets=[dict(cidr="198.51.100.0/24", via=ip)]
                                  if nid == "1002" else []))
    return dict(success=True, fixture=MARK, nodes=nodes, active_count=1 if nodes else 0,
                endpoint_tree=dict(endpoints=endpoints, total_subnets=1 if endpoints else 0))


def context(state, query):
    data = peers(state)
    data.update(query=query, token=TOKEN, node_tab=query.get("tab", "peers"),
                active_tab=query.get("tab", "status"), node_id="1001", diag_node_id="1001",
                vpn_status="running", is_guest=False, peer_keys=[], priv_key="",
                zone=dict(zone_name=MARK), router_info=dict(vpn_iface="tun-fixture", vpn_ip="10.254.0.1"),
                local_cfgs=dict(node_conf_ok=True, route_conf_ok=True, address_conf_ok=True,
                                node_conf="# " + MARK + "\nnodeid 1001\n",
                                route_conf="# " + MARK + "\n1002|10.254.0.2|255.255.255.255\n",
                                address_conf="# " + MARK + "\n"),
                mynetd_status="running", mynetd_pid=12345, enable_status="enabled",
                gw_info=dict(connected=True, gateway=MARK), remote_monitor_enabled=False,
                vpn_iface=dict(interface="tun-fixture", state="UP (" + MARK + ")", mtu=1450),
                tun_iface="tun-fixture", nat_outbound=True, nat_inbound=False,
                fw_info=dict(mynet_zone_exists=True, mynet_masq=True, forwards=[]),
                os_routes=[dict(destination="198.51.100.0/24", gateway="10.254.0.2",
                                iface="tun-fixture", proto="static", is_mynet=True, deletable=True),
                           dict(destination="default", gateway="192.0.2.1", iface="fixture-eth",
                                proto="static", is_mynet=False, deletable=False, protect_reason=MARK)],
                route_conf="# " + MARK, ip_route=MARK + "\n198.51.100.0/24 via 10.254.0.2 dev tun-fixture",
                log_content=LOG, log_path=MARK, log_lines=200)
    if state == "error":
        data["node_err"] = MARK + ": simulated peer read error"
    return data


def lua_literal(value):
    """Serialize data only, with byte escapes (works on Lua 5.1+ without JSON)."""
    if value is None:
        return "nil"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, str):
        return '"' + ''.join('\\%03d' % b for b in value.encode()) + '"'
    if isinstance(value, list):
        return "{" + ",".join(map(lua_literal, value)) + "}"
    return "{" + ",".join("[" + lua_literal(k) + "]=" + lua_literal(v)
                           for k, v in value.items()) + "}"


class FixtureServer(ThreadingHTTPServer):
    def __init__(self, port=18096):
        self.lua = shutil.which("lua") or shutil.which("lua5.1")
        if not self.lua:
            raise RuntimeError("Installed Lua is required; no dependencies will be installed")
        self.state = "populated"
        self.counts = Counter()
        self.lock = threading.Lock()
        super().__init__(("127.0.0.1", port), Handler)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def send(self, status, body, content_type="application/json; charset=utf-8"):
        if isinstance(body, dict):
            body = json.dumps(dict(fixture=MARK, **body), ensure_ascii=False).encode()
        elif isinstance(body, str):
            body = body.encode()
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        # Fixture templates/assets must never contact a real service.
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'self'")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.handle_request()

    def do_POST(self):
        self.handle_request()

    def handle_request(self):
        port = self.server.server_port
        hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
        if self.headers.get("Host") not in hosts or (
                self.headers.get("Origin") and self.headers["Origin"] not in {"http://" + h for h in hosts}):
            return self.send(403, dict(success=False, error=MARK + ": local origin required"))
        parsed = urlsplit(self.path)
        path = parsed.path
        query = {k: v[-1] for k, v in parse_qs(parsed.query).items()}
        with self.server.lock:
            self.server.counts[self.command + " " + path] += 1
            state = self.server.state
        if self.command == "POST":
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 <= size <= 1048576:
                    return self.send(413, dict(success=False, error=MARK + ": body too large"))
                body = self.rfile.read(size).decode()
                params = (json.loads(body) if self.headers.get_content_type() == "application/json"
                          else {k: v[-1] for k, v in parse_qs(body).items()})
                if not isinstance(params, dict):
                    raise ValueError("object required")
            except (ValueError, UnicodeError):
                return self.send(400, dict(success=False, error=MARK + ": malformed body"))
            if params.get("token") != TOKEN:
                with self.server.lock:
                    self.server.counts["rejected_token"] += 1
                return self.send(403, dict(success=False, error=MARK + ": invalid token"))
        if path == "/fixture" and self.command == "GET":
            if "state" in query:
                if query["state"] not in STATES:
                    return self.send(400, dict(success=False, error=MARK + ": invalid state"))
                with self.server.lock:
                    self.server.state = state = query["state"]
            return self.send(200, dict(success=True, state=state))
        if path == "/fixture/stats" and self.command == "GET":
            with self.server.lock:
                stats = dict(self.server.counts)
            return self.send(200, dict(state=state, counts=stats))
        if path in {BASE + "service/op", "/service/op"}:
            if self.command != "POST":
                return self.send(405, dict(success=False, error=MARK + ": POST required"))
            with self.server.lock:
                self.server.counts["service_operations"] += 1
            return self.send(200, dict(success=True, message=MARK + ": success (no operation executed)"))
        api = None
        for prefix in (BASE + "api/", "/api/"):
            if path.startswith(prefix):
                api = path[len(prefix):]
        if api in {"gnb_nodes", "diagnose", "logs_tail"}:
            if state == "error":
                return self.send(503, dict(success=False, error=MARK + ": simulated failure"))
            if api == "gnb_nodes":
                payload = peers(state)
                payload.pop("fixture")
                return self.send(200, payload)
            if api == "logs_tail":
                return self.send(200, dict(success=True, log=LOG))
            return self.send(200, dict(success=True, all_ok=False, checks=[
                dict(name="fixture", label=MARK + ' <img src=x onerror="alert(1)"> & \'label\'',
                     ok=True, detail=MARK + ' <script>alert("fixture")</script> & < > " \' '),
                dict(name="simulated_warning", label=MARK + " warning", ok=False,
                     detail=MARK + ": intentional diagnostic warning; no system probe")], gnb_log=LOG))
        if api in WRITE_APIS:
            if self.command != "POST":
                return self.send(405, dict(success=False, error=MARK + ": POST required"))
            return self.send(200, dict(success=True, message=MARK + ": success (not persisted)"))
        if self.command == "GET" and path.startswith("/luci-static/resources/mynet/"):
            assets = (ROOT / "htdocs/luci-static/resources/mynet").resolve()
            target = (ROOT / "htdocs" / unquote(path).lstrip("/")).resolve()
            if target.is_relative_to(assets) and target.is_file():
                return self.send(200, target.read_bytes(), mimetypes.guess_type(target)[0] or "application/octet-stream")
        if self.command == "GET" and (path == "/" or path in {BASE + "node", BASE + "service"}):
            page = "node" if path == "/" else path.rsplit("/", 1)[-1]
            try:
                result = subprocess.run([self.server.lua, str(ROOT / "tests/render_preview.lua"), str(ROOT), page],
                                        input=lua_literal(context(state, query)), text=True,
                                        capture_output=True, timeout=10, check=True)
                return self.send(200, result.stdout, "text/html; charset=utf-8")
            except (subprocess.SubprocessError, OSError) as exc:
                return self.send(500, dict(success=False, error=MARK + ": render failed",
                                           detail=getattr(exc, "stderr", None) or str(exc)))
        self.send(404, dict(success=False, error=MARK + ": unsupported fixture route"))


def smoke():
    """HTTP rendering/syntax/contract smoke only, not browser or device acceptance."""
    server = FixtureServer(0)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    origin = f"http://127.0.0.1:{server.server_port}"

    def request(path, data=None, expected=200, headers=None):
        req = Request(origin + path, data=data.encode() if data is not None else None, headers=headers or {})
        try:
            response = urlopen(req, timeout=15)
        except HTTPError as exc:
            response = exc
        with response:
            content = response.read().decode()
            assert response.status == expected, (path, response.status, content)
            return content

    try:
        pages = [("node", t) for t in ("peers", "config", "tree")]
        pages += [("service", t) for t in ("status", "network", "log", "diagnose")]
        node = shutil.which("node")
        assert node, "Installed Node required only for --smoke JS syntax checks"
        for page, tab in pages:
            html = request(BASE + page + "?tab=" + tab)
            assert MARK in html and "<%" not in html and "fixture-token" in html
            for js in re.findall(r"<script\b[^>]*>(.*?)</script>", html, re.S):
                subprocess.run([node, "--check"], input=js, text=True, check=True, capture_output=True)
        js = request("/luci-static/resources/mynet/js/mynet.js")
        assert js == (ROOT / "htdocs/luci-static/resources/mynet/js/mynet.js").read_text()
        subprocess.run([node, "--check"], input=js, text=True, check=True, capture_output=True)
        request("/luci-static/resources/mynet/css/mynet.css")
        for state in ("empty", "populated", "error", "populated"):
            request("/fixture?state=" + state)
            html = request(BASE + "node?tab=peers")
            assert "<%" not in html and MARK in html
            for api in ("gnb_nodes", "diagnose", "logs_tail"):
                body = json.loads(request(BASE + "api/" + api, "token=" + TOKEN,
                                          expected=503 if state == "error" else 200))
                if state != "error" and api == "gnb_nodes":
                    assert len(body["endpoint_tree"]["endpoints"]) == (0 if state == "empty" else 2)
                    assert len(body["nodes"]) == (0 if state == "empty" else 2)
                if state != "error" and api == "diagnose":
                    assert '<img' in body["checks"][0]["label"] and '<script>' in body["checks"][0]["detail"]
        request("/api/diagnose", "", expected=403)
        request(BASE + "service/op", "service=mynet&op=restart", expected=403)
        request(BASE + "service/op", "token=wrong", expected=403)
        request(BASE + "service/op", "service=mynet&op=restart&token=" + TOKEN)
        request(BASE + "service/op", expected=405)
        request("/fixture", expected=403, headers={"Origin": "https://example.invalid"})
        stats = json.loads(request("/fixture/stats"))["counts"]
        assert stats["service_operations"] == 1 and stats["rejected_token"] == 3
        print(MARK + ": PASS 7 rendered pages + inline/shared JS syntax + assets + state recovery + token/origin checks")
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=18096)
    parser.add_argument("--smoke", action="store_true")
    args = parser.parse_args()
    if args.smoke:
        smoke()
    else:
        server = FixtureServer(args.port)
        print(f"{MARK}: http://127.0.0.1:{server.server_port}{BASE}node?tab=peers", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            server.server_close()
