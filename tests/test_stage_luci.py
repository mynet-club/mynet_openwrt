"""Check the actual menu-to-view-to-RPC chain installed by both entry points."""

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
MENU = Path("usr/share/luci/menu.d/luci-app-mynet.json")
RES = Path("luci-static/resources")


class LuCIAssets(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.src = Path(tmp.name)
        for path in (Path("tools/stage_luci.py"), "root" / MENU):
            (self.src / path).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / path, self.src / path)
        shutil.copytree(ROOT / "htdocs" / RES, self.src / "htdocs" / RES)

    def install(self, name):
        dest = self.src / name
        subprocess.run([sys.executable, self.src / "tools/stage_luci.py", dest], check=True)
        resources = dest / "www" / RES
        raw = (dest / MENU).read_bytes()
        self.assertTrue(raw.endswith(b"}"), "ucode stream parser needs EOF after the JSON object")
        menu = json.loads(raw)
        original = json.loads((ROOT / "root" / MENU).read_text())
        rpc, = (resources / "mynet").glob("rpc_*.js")
        self.assertEqual(rpc.read_bytes(), (self.src / "htdocs" / RES / "mynet/rpc.js").read_bytes())
        paths = {}
        for route, entry in menu.items():
            if entry["action"]["type"] == "view":
                path = entry["action"]["path"]
                view = (resources / "view" / (path + ".js")).read_text()
                self.assertIn(f"'require mynet.{rpc.stem} as mynet';", view)
                self.assertNotIn("'require mynet.rpc as mynet';", view)
                paths[route] = path
                entry["action"]["path"] = original[route]["action"]["path"]
        self.assertEqual(menu, original)
        self.assertEqual(len(paths), 10)
        self.assertIn("admin/services/mynet/smart-gateway", paths)
        return paths

    def test_rpc_upgrade_bypasses_both_old_view_and_old_rpc_cache(self):
        old = self.install("old")
        self.assertEqual(old, self.install("same"))
        with (self.src / "htdocs" / RES / "mynet/rpc.js").open("a") as f:
            f.write("\n// New RPC revision\n")
        new = self.install("new")
        self.assertTrue(set(old.values()).isdisjoint(new.values()))

    def test_view_only_upgrade_preserves_unrelated_urls(self):
        old = self.install("old")
        with (self.src / "htdocs" / RES / "view/mynet/wizard.js").open("a") as f:
            f.write("\n// New wizard revision\n")
        new = self.install("new")
        self.assertEqual([k for k in old if old[k] != new[k]], ["admin/services/mynet/wizard"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
