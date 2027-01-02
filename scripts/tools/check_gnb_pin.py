"""Check the OpenWrt source pins and the embedded GNB tool suite."""
import hashlib
import json
import re
from pathlib import Path
import sys
import tarfile


def read_manifest(archive):
    manifests = [m for m in archive if m.name in ("MANIFEST.json", "./MANIFEST.json")]
    if len(manifests) != 1 or not manifests[0].isfile():
        raise ValueError("Expected one MANIFEST.json")
    return json.load(archive.extractfile(manifests[0]))


def check_sources(pins, directory):
    # The bootstrap updater and the Agent ship from the same source checkout.
    for product, ref, version in (
        ("mynet-agent", "MYNET_AGENT_REF", "MYNET_AGENT_V2_VERSION"),
        ("mynet-updater", "MYNET_AGENT_REF", "MYNET_UPDATER_VERSION"),
        ("utc-client", "MYNET_UTC_REF", "MYNET_UTC_VERSION"),
    ):
        with tarfile.open(directory / (product + ".tgz"), "r:gz") as archive:
            data = read_manifest(archive)
        if (data.get("package") != product or data.get("git_commit") != pins[ref]
                or not re.fullmatch(r"[0-9a-f]{40}", pins[ref])):
            raise ValueError(product + " source does not match versions.mk")
        if not pins[version] or data.get("version") != pins[version]:
            raise ValueError(product + " version does not match versions.mk")


def check(lock, package, *, bundle=False):
    pins = dict(line.split(":=", 1) for line in Path(lock).read_text().splitlines()
                if line.startswith("MYNET_") and ":=" in line)
    if (pins.get("MYNET_GNB_SCOPE") != "public-beta" or
            pins.get("MYNET_GNB_CHECKOUT") != "f52186e2110581038d11ade38cc573f45bce9bf0" or
            pins.get("MYNET_GNB_REF") != "1dd0a257834eb6c027b931f35a4feaf855147553" or
            pins.get("MYNET_GNB_VERSION") != "1.7.0-beta-rc.5"):
        raise ValueError("Unapproved GNB public beta inputs")
    if bundle:
        check_sources(pins, Path(package).parent)
    with tarfile.open(package, "r:gz") as archive:
        data = read_manifest(archive)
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
    if sys.argv[1:2] == ["--bundle"]:
        check(*sys.argv[2:], bundle=True)
    else:
        check(*sys.argv[1:])
