"""A mixed V2 bundle must fail before the SDK stages an installer."""
import io
import json
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts/tools"))
from check_gnb_pin import check_sources


class ComponentPins(unittest.TestCase):
    def test_sources(self):
        pins = dict(line.split(":=", 1) for line in (ROOT / "versions.mk").read_text().splitlines()
                    if line.startswith("MYNET_") and ":=" in line)
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)

            def write(product, revision):
                raw = json.dumps({"package": product, "git_commit": revision}).encode()
                info = tarfile.TarInfo("MANIFEST.json")
                info.size = len(raw)
                with tarfile.open(directory / (product + ".tgz"), "w:gz") as archive:
                    archive.addfile(info, io.BytesIO(raw))

            refs = {"mynet-agent": pins["MYNET_AGENT_REF"],
                    "mynet-updater": pins["MYNET_AGENT_REF"],
                    "utc-client": pins["MYNET_UTC_REF"]}
            for product, revision in refs.items():
                write(product, revision)
            check_sources(pins, directory)
            for product, revision in refs.items():
                with self.subTest(product=product):
                    write(product, "0" * 40)
                    with self.assertRaisesRegex(ValueError, product):
                        check_sources(pins, directory)
                    write(product, revision)


if __name__ == "__main__":
    unittest.main()
