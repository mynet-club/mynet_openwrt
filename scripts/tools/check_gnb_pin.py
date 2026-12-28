"""Compare the embedded GNB package with the OpenWrt component lock."""
import hashlib
import json
import re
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
        roles = {"gnb", "gnb_es", "gnb_crypto", "gnb_ctl"}
        target = data.get("target", {})
        if target.get("os") != "openwrt" or target.get("libc") != "musl":
            raise ValueError("Expected OpenWrt musl")
        cohort = set()
        files = data["files"]
        if set(files) != {"bin/" + name for name in roles}:
            raise ValueError("Expected exactly four GNB tools")
        for name, digest in files.items():
            members = [m for m in archive if m.name == name]
            if len(members) != 1 or not members[0].isfile():
                raise ValueError(name)
            body = archive.extractfile(members[0]).read()
            if hashlib.sha256(body).hexdigest() != digest:
                raise ValueError("Hash mismatch " + name)
            marks = re.findall(rb"MYNET-GNB/([0-9a-f-]{36})/([a-z_]+)\x00", body)
            if len(marks) != 1 or marks[0][1] != name[4:].encode():
                raise ValueError("Missing or incorrect suite marker " + name)
            cohort.add(marks[0][0])
            if name == "bin/gnb" and not all(x in body for x in (
                    b" probe-v1 probe-v2\0", b" proxy\0", b"/probe.enabled",
                    b"/proxy.conf", b"ingress_open")):
                raise ValueError("Expected full Probe and proxy")
        if len(cohort) != 1:
            raise ValueError("Mixed GNB builds")
    if (data.get("package"), data.get("version"), data.get("git_commit")) != (
            "gnb", pins["MYNET_GNB_VERSION"], pins["MYNET_GNB_REF"]):
        raise ValueError("GNB package does not match versions.mk")


if __name__ == "__main__":
    check(*sys.argv[1:])
