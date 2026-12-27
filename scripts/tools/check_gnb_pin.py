"""Compare the embedded GNB package with the OpenWrt component lock."""
import json
from pathlib import Path
import sys
import tarfile


def check(lock, package):
    pins = dict(line.split(":=", 1) for line in Path(lock).read_text().splitlines()
                if line.startswith("MYNET_GNB_"))
    with tarfile.open(package, "r:gz") as archive:
        manifests = [m for m in archive if m.name in ("MANIFEST.json", "./MANIFEST.json")]
        if len(manifests) != 1 or not manifests[0].isfile():
            raise ValueError("Expected one GNB MANIFEST.json")
        data = json.load(archive.extractfile(manifests[0]))
    if (data.get("package"), data.get("version"), data.get("git_commit")) != (
            "gnb", pins["MYNET_GNB_VERSION"], pins["MYNET_GNB_REF"]):
        raise ValueError("GNB package does not match versions.mk")


if __name__ == "__main__":
    check(*sys.argv[1:])
