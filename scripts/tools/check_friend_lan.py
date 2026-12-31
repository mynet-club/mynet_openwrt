#!/usr/bin/env python3
"""Read-only packaging gate for friend-lan binary capability markers.

Inspects gnb.tgz (bin/gnb) and mynet-agent.tgz (bin/mynetd and bin/mynet) inside a V2
packages directory strictly in memory using the Python standard library.
Never extracts files to disk and never executes packaged binaries.
"""

from __future__ import annotations

import argparse
import os
import stat
import sys
import tarfile
import zlib
from typing import Dict, Sequence, Tuple

DEFAULT_MAX_ARCHIVE_BYTES = 64 * 1024 * 1024
DEFAULT_MAX_MEMBER_BYTES = 64 * 1024 * 1024
DEFAULT_MAX_MEMBERS = 4096

REQUIRED_CHECKS: Tuple[Tuple[str, str, Tuple[bytes, ...]], ...] = (
    ("gnb.tgz", "bin/gnb", (b"friend-lan.ready", b"#fl1p:", b"#fl1end:", b"friend-lan.lease")),
    ("mynet-agent.tgz", "bin/mynetd", (b"friend-lan.ready", b"/api/v1/node/friend-lan")),
    ("mynet-agent.tgz", "bin/mynet", (b"friend-lan.applied", b"#fl1p:")),
)


class FriendLanCheckError(Exception):
    """Raised when a package fails friend-lan capability or safety checks."""


def _normalize_member_name(name: str) -> str:
    if not name or "\x00" in name or "\\" in name:
        raise FriendLanCheckError(f"invalid tar member path: {name!r}")
    if name.startswith("/"):
        raise FriendLanCheckError(f"absolute tar member path not allowed: {name!r}")
    parts = []
    for part in name.split("/"):
        if part == "..":
            raise FriendLanCheckError(f"path traversal member not allowed: {name!r}")
        if part in ("", "."):
            continue
        parts.append(part)
    return "/".join(parts)


def _open_regular_file_nofollow(path: str, max_archive_bytes: int):
    try:
        st = os.lstat(path)
    except FileNotFoundError as exc:
        raise FriendLanCheckError(f"missing archive: {path}") from exc
    except OSError as exc:
        raise FriendLanCheckError(f"cannot stat archive {path}: {exc}") from exc

    if stat.S_ISLNK(st.st_mode):
        raise FriendLanCheckError(f"archive must not be a symlink: {path}")
    if not stat.S_ISREG(st.st_mode):
        raise FriendLanCheckError(f"archive must be a regular file: {path}")
    if st.st_size <= 0:
        raise FriendLanCheckError(f"archive is empty: {path}")
    if st.st_size > max_archive_bytes:
        raise FriendLanCheckError(
            f"archive exceeds size limit ({st.st_size} > {max_archive_bytes}): {path}"
        )

    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(path, flags)
    except OSError as exc:
        raise FriendLanCheckError(f"failed to open archive {path}: {exc}") from exc

    try:
        fst = os.fstat(fd)
        if not stat.S_ISREG(fst.st_mode):
            raise FriendLanCheckError(f"archive is not a regular file: {path}")
        if fst.st_size <= 0 or fst.st_size > max_archive_bytes:
            raise FriendLanCheckError(
                f"archive size out of bounds ({fst.st_size}): {path}"
            )
        return os.fdopen(fd, "rb")
    except Exception:
        os.close(fd)
        raise


def check_archive_binary(
    archive_path: str,
    target_member: str,
    required_markers: Sequence[bytes],
    *,
    max_archive_bytes: int = DEFAULT_MAX_ARCHIVE_BYTES,
    max_member_bytes: int = DEFAULT_MAX_MEMBER_BYTES,
    max_members: int = DEFAULT_MAX_MEMBERS,
) -> Dict[str, int]:
    """Validate a single .tgz archive and verify required markers in target_member."""
    if max_archive_bytes <= 0 or max_member_bytes <= 0 or max_members <= 0:
        raise ValueError("limits must be positive integers")

    archive_name = os.path.basename(archive_path)
    target_norm = _normalize_member_name(target_member)
    target_data = None
    target_matches = 0
    member_count = 0
    seen_non_dir_paths = set()

    try:
        with _open_regular_file_nofollow(archive_path, max_archive_bytes) as raw_fh:
            with tarfile.open(fileobj=raw_fh, mode="r:gz") as tf:
                for member in tf:
                    member_count += 1
                    if member_count > max_members:
                        raise FriendLanCheckError(
                            f"archive {archive_name} exceeds max member limit ({max_members})"
                        )

                    norm = _normalize_member_name(member.name)

                    if norm == target_norm:
                        target_matches += 1
                        if target_matches > 1:
                            raise FriendLanCheckError(
                                f"duplicate entry for {target_norm} in {archive_name}"
                            )
                        if member.issym() or member.islnk():
                            raise FriendLanCheckError(
                                f"symlink/hardlink not allowed for {target_norm} in {archive_name}"
                            )
                        if not member.isreg():
                            raise FriendLanCheckError(
                                f"non-regular entry for {target_norm} in {archive_name}"
                            )
                        if member.size < 0 or member.size > max_member_bytes:
                            raise FriendLanCheckError(
                                f"entry {target_norm} in {archive_name} exceeds size limit "
                                f"({member.size} > {max_member_bytes})"
                            )

                        extracted = tf.extractfile(member)
                        if extracted is None:
                            raise FriendLanCheckError(
                                f"unable to read entry {target_norm} in {archive_name}"
                            )
                        data = extracted.read(max_member_bytes + 1)
                        if len(data) > max_member_bytes:
                            raise FriendLanCheckError(
                                f"entry {target_norm} in {archive_name} exceeds size limit "
                                f"({len(data)} > {max_member_bytes})"
                            )
                        if len(data) != member.size:
                            raise FriendLanCheckError(
                                f"truncated entry {target_norm} in {archive_name}"
                            )
                        target_data = data
                    elif norm and not member.isdir():
                        if norm in seen_non_dir_paths:
                            raise FriendLanCheckError(
                                f"duplicate entry {norm} in {archive_name}"
                            )
                        seen_non_dir_paths.add(norm)
    except FriendLanCheckError:
        raise
    except (tarfile.TarError, EOFError, OSError, zlib.error) as exc:
        raise FriendLanCheckError(
            f"malformed archive {archive_name}: {exc}"
        ) from exc

    if target_data is None:
        raise FriendLanCheckError(
            f"missing required entry {target_norm} in {archive_name}"
        )

    missing = [
        marker.decode("ascii", errors="replace")
        for marker in required_markers
        if marker not in target_data
    ]
    if missing:
        raise FriendLanCheckError(
            f"{archive_name}:{target_norm} missing required capability marker(s): "
            + ", ".join(missing)
        )

    return {"size": len(target_data), "members": member_count}


def check_bundle_dir(
    bundle_dir: str,
    *,
    max_archive_bytes: int = DEFAULT_MAX_ARCHIVE_BYTES,
    max_member_bytes: int = DEFAULT_MAX_MEMBER_BYTES,
    max_members: int = DEFAULT_MAX_MEMBERS,
) -> Dict[str, Dict[str, int]]:
    """Validate all required friend-lan package binaries in bundle_dir."""
    try:
        st = os.lstat(bundle_dir)
    except FileNotFoundError as exc:
        raise FriendLanCheckError(f"missing bundle directory: {bundle_dir}") from exc
    except OSError as exc:
        raise FriendLanCheckError(f"cannot stat bundle directory {bundle_dir}: {exc}") from exc

    if stat.S_ISLNK(st.st_mode):
        raise FriendLanCheckError(f"bundle directory must not be a symlink: {bundle_dir}")
    if not stat.S_ISDIR(st.st_mode):
        raise FriendLanCheckError(f"bundle path is not a directory: {bundle_dir}")

    results: Dict[str, Dict[str, int]] = {}
    for archive_name, target_member, markers in REQUIRED_CHECKS:
        archive_path = os.path.join(bundle_dir, archive_name)
        results[archive_name if archive_name not in results else target_member] = check_archive_binary(
            archive_path,
            target_member,
            markers,
            max_archive_bytes=max_archive_bytes,
            max_member_bytes=max_member_bytes,
            max_members=max_members,
        )
    return results


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Verify friend-lan capability markers in V2 package archives."
    )
    parser.add_argument(
        "--bundle",
        required=True,
        metavar="DIR",
        help="Path to V2_PACKAGES_DIR containing gnb.tgz and mynet-agent.tgz",
    )
    parser.add_argument(
        "--max-archive-bytes",
        type=int,
        default=DEFAULT_MAX_ARCHIVE_BYTES,
        help="Maximum allowed compressed archive size in bytes",
    )
    parser.add_argument(
        "--max-member-bytes",
        type=int,
        default=DEFAULT_MAX_MEMBER_BYTES,
        help="Maximum allowed uncompressed target binary size in bytes",
    )
    parser.add_argument(
        "--max-members",
        type=int,
        default=DEFAULT_MAX_MEMBERS,
        help="Maximum allowed tar entries per archive",
    )
    args = parser.parse_args(argv)

    try:
        check_bundle_dir(
            args.bundle,
            max_archive_bytes=args.max_archive_bytes,
            max_member_bytes=args.max_member_bytes,
            max_members=args.max_members,
        )
    except (FriendLanCheckError, ValueError) as exc:
        print(f"✗ friend-lan gate failed: {exc}", file=sys.stderr)
        return 1

    return 0


if __name__ == "__main__":
    sys.exit(main())
