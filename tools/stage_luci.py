"""Install LuCI views with cache keys that follow their shared RPC module."""

import hashlib
import json
import sys
from pathlib import Path


RESOURCES = Path("luci-static/resources")
MENU = Path("usr/share/luci/menu.d/luci-app-mynet.json")
IMPORT = b"'require mynet.rpc as mynet';"


def install_js(directory, name, content):
    suffix = hashlib.sha256(content).hexdigest()[:16]
    module = f"{name}_{suffix}"
    directory.mkdir(parents=True, exist_ok=True)
    (directory / (module + ".js")).write_bytes(content)
    return module


def stage(source, dest):
    src = source / "htdocs" / RESOURCES
    out = dest / "www" / RESOURCES
    menu = json.loads((source / "root" / MENU).read_text(encoding="utf-8"))

    # LuCI's ?v= depends on luci-base, which may not change on an app upgrade.
    # Pin the dependency first, then hash the actual bytes served for each view.
    rpc = install_js(out / "mynet", "rpc", (src / "mynet/rpc.js").read_bytes())
    dependency = f"'require mynet.{rpc} as mynet';".encode("ascii")
    for entry in menu.values():
        action = entry["action"]
        if action["type"] != "view":
            continue
        path = Path(action["path"])
        if path.parent != Path("mynet") or not path.name.isidentifier():
            raise ValueError(f"Unexpected MyNet view path: {path}")
        view = (src / "view" / path.with_suffix(".js")).read_bytes()
        if view.count(IMPORT) != 1:
            raise ValueError(f"Missing or ambiguous RPC import in {path}")
        name = install_js(out / "view/mynet", path.name, view.replace(IMPORT, dependency))
        action["path"] = f"mynet/{name}"

    # Only change the server-side view target. Public URLs and ACLs stay intact.
    target = dest / MENU
    target.parent.mkdir(parents=True, exist_ok=True)
    # OpenWrt 24.10 ucode json(open(...)) rejects a trailing newline in
    # a separate read after a 2048-byte JSON value. End exactly at '}'.
    target.write_text(json.dumps(menu, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    stage(Path(__file__).resolve().parents[1], Path(sys.argv[1]))
