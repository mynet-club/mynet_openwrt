#!/usr/bin/env python3
"""Unit tests for scripts/tools/check_friend_lan.py."""

from __future__ import annotations

import io
import os
import sys
import tarfile
import tempfile
import unittest

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
TOOLS_DIR = os.path.join(REPO_ROOT, "scripts", "tools")
if TOOLS_DIR not in sys.path:
    sys.path.insert(0, TOOLS_DIR)

import check_friend_lan  # noqa: E402

VALID_GNB = b"\x7fELF...friend-lan.ready...#fl1p:...#fl1end:...friend-lan.lease"
VALID_MYNET = b"friend-lan.applied...#fl1p:"
VALID_MYNETD = b"\x7fELF...friend-lan.ready.../api/v1/node/friend-lan...end"


def _write_tgz(path: str, entries) -> None:
    """Create a .tgz file from a list of (tarinfo, payload_bytes_or_None)."""
    with tarfile.open(path, "w:gz") as tf:
        for info, payload in entries:
            if payload is None:
                tf.addfile(info)
            else:
                info.size = len(payload)
                tf.addfile(info, io.BytesIO(payload))


def _reg(name: str, payload: bytes):
    info = tarfile.TarInfo(name=name)
    info.type = tarfile.REGTYPE
    info.size = len(payload)
    return info, payload


def _sym(name: str, linkname: str):
    info = tarfile.TarInfo(name=name)
    info.type = tarfile.SYMTYPE
    info.linkname = linkname
    return info, None


def _hardlink(name: str, linkname: str):
    info = tarfile.TarInfo(name=name)
    info.type = tarfile.LNKTYPE
    info.linkname = linkname
    return info, None


def _dir(name: str):
    info = tarfile.TarInfo(name=name)
    info.type = tarfile.DIRTYPE
    return info, None


class CheckFriendLanTests(unittest.TestCase):
    def _make_valid_bundle(self, tmpdir: str, *, dot_slash: bool = False) -> None:
        prefix = "./" if dot_slash else ""
        _write_tgz(
            os.path.join(tmpdir, "gnb.tgz"),
            [
                _dir(f"{prefix}bin"),
                _reg(f"{prefix}bin/gnb", VALID_GNB),
            ],
        )
        _write_tgz(
            os.path.join(tmpdir, "mynet-agent.tgz"),
            [
                _dir(f"{prefix}bin"),
                _reg(f"{prefix}bin/mynetd", VALID_MYNETD),
                _reg(f"{prefix}bin/mynet", VALID_MYNET),
            ],
        )

    def test_valid_bundle_passes(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            self._make_valid_bundle(tmpdir)
            res = check_friend_lan.check_bundle_dir(tmpdir)
            self.assertIn("gnb.tgz", res)
            self.assertIn("mynet-agent.tgz", res)
            self.assertEqual(check_friend_lan.main(["--bundle", tmpdir]), 0)

    def test_valid_bundle_with_dot_slash_prefix_passes(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            self._make_valid_bundle(tmpdir, dot_slash=True)
            self.assertEqual(check_friend_lan.main(["--bundle", tmpdir]), 0)

    def test_missing_archive_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            _write_tgz(
                os.path.join(tmpdir, "gnb.tgz"),
                [_reg("bin/gnb", VALID_GNB)],
            )
            with self.assertRaisesRegex(check_friend_lan.FriendLanCheckError, "missing archive"):
                check_friend_lan.check_bundle_dir(tmpdir)
            self.assertEqual(check_friend_lan.main(["--bundle", tmpdir]), 1)

    def test_missing_target_entry_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            self._make_valid_bundle(tmpdir)
            _write_tgz(
                os.path.join(tmpdir, "gnb.tgz"),
                [_reg("bin/other", VALID_GNB)],
            )
            with self.assertRaisesRegex(check_friend_lan.FriendLanCheckError, "missing required entry"):
                check_friend_lan.check_bundle_dir(tmpdir)

    def test_missing_gnb_markers_fail(self) -> None:
        for payload, missing in (
            (b"friend-lan.ready only", "#fl1"),
            (b"#fl1 only", "friend-lan.ready"),
        ):
            with self.subTest(missing=missing):
                with tempfile.TemporaryDirectory() as tmpdir:
                    self._make_valid_bundle(tmpdir)
                    _write_tgz(
                        os.path.join(tmpdir, "gnb.tgz"),
                        [_reg("bin/gnb", payload)],
                    )
                    with self.assertRaisesRegex(check_friend_lan.FriendLanCheckError, missing):
                        check_friend_lan.check_bundle_dir(tmpdir)

    def test_incomplete_policy_parser_or_legacy_cli_fails(self) -> None:
        for marker in (b"#fl1p:", b"#fl1end:", b"friend-lan.lease"):
            with self.subTest(marker=marker), tempfile.TemporaryDirectory() as d:
                self._make_valid_bundle(d)
                _write_tgz(os.path.join(d, "gnb.tgz"),
                           [_reg("bin/gnb", VALID_GNB.replace(marker, b""))])
                with self.assertRaises(check_friend_lan.FriendLanCheckError):
                    check_friend_lan.check_bundle_dir(d)
        with tempfile.TemporaryDirectory() as d:
            self._make_valid_bundle(d)
            _write_tgz(os.path.join(d, "mynet-agent.tgz"),
                       [_reg("bin/mynetd", VALID_MYNETD), _reg("bin/mynet", b"old CLI")])
            with self.assertRaisesRegex(check_friend_lan.FriendLanCheckError, "friend-lan.applied"):
                check_friend_lan.check_bundle_dir(d)

    def test_missing_mynetd_markers_fail(self) -> None:
        for payload, missing in (
            (b"friend-lan.ready only", "/api/v1/node/friend-lan"),
            (b"/api/v1/node/friend-lan only", "friend-lan.ready"),
        ):
            with self.subTest(missing=missing):
                with tempfile.TemporaryDirectory() as tmpdir:
                    self._make_valid_bundle(tmpdir)
                    _write_tgz(
                        os.path.join(tmpdir, "mynet-agent.tgz"),
                        [_reg("bin/mynetd", payload)],
                    )
                    with self.assertRaisesRegex(check_friend_lan.FriendLanCheckError, missing):
                        check_friend_lan.check_bundle_dir(tmpdir)

    def test_symlink_archive_file_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            self._make_valid_bundle(tmpdir)
            real_path = os.path.join(tmpdir, "real_gnb.tgz")
            gnb_path = os.path.join(tmpdir, "gnb.tgz")
            os.rename(gnb_path, real_path)
            os.symlink(real_path, gnb_path)
            with self.assertRaisesRegex(check_friend_lan.FriendLanCheckError, "symlink"):
                check_friend_lan.check_bundle_dir(tmpdir)

    def test_symlink_bundle_dir_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            real_dir = os.path.join(tmpdir, "real")
            os.mkdir(real_dir)
            self._make_valid_bundle(real_dir)
            link_dir = os.path.join(tmpdir, "link")
            os.symlink(real_dir, link_dir)
            with self.assertRaisesRegex(check_friend_lan.FriendLanCheckError, "symlink"):
                check_friend_lan.check_bundle_dir(link_dir)

    def test_symlink_member_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            self._make_valid_bundle(tmpdir)
            _write_tgz(
                os.path.join(tmpdir, "gnb.tgz"),
                [
                    _reg("bin/real_gnb", VALID_GNB),
                    _sym("bin/gnb", "real_gnb"),
                ],
            )
            with self.assertRaisesRegex(check_friend_lan.FriendLanCheckError, "symlink/hardlink"):
                check_friend_lan.check_bundle_dir(tmpdir)

    def test_hardlink_member_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            self._make_valid_bundle(tmpdir)
            _write_tgz(
                os.path.join(tmpdir, "mynet-agent.tgz"),
                [
                    _reg("bin/real_mynetd", VALID_MYNETD),
                    _hardlink("bin/mynetd", "bin/real_mynetd"),
                ],
            )
            with self.assertRaisesRegex(check_friend_lan.FriendLanCheckError, "symlink/hardlink"):
                check_friend_lan.check_bundle_dir(tmpdir)

    def test_duplicate_target_entry_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            self._make_valid_bundle(tmpdir)
            _write_tgz(
                os.path.join(tmpdir, "gnb.tgz"),
                [
                    _reg("bin/gnb", VALID_GNB),
                    _reg("./bin/gnb", VALID_GNB),
                ],
            )
            with self.assertRaisesRegex(check_friend_lan.FriendLanCheckError, "duplicate"):
                check_friend_lan.check_bundle_dir(tmpdir)

    def test_malformed_archive_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            self._make_valid_bundle(tmpdir)
            with open(os.path.join(tmpdir, "gnb.tgz"), "wb") as fh:
                fh.write(b"not a valid gzip tar archive")
            with self.assertRaisesRegex(check_friend_lan.FriendLanCheckError, "malformed archive"):
                check_friend_lan.check_bundle_dir(tmpdir)

    def test_truncated_gzip_archive_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            self._make_valid_bundle(tmpdir)
            gnb_path = os.path.join(tmpdir, "gnb.tgz")
            with open(gnb_path, "rb") as fh:
                raw = fh.read()
            with open(gnb_path, "wb") as fh:
                fh.write(raw[: max(1, len(raw) // 2)])
            with self.assertRaisesRegex(check_friend_lan.FriendLanCheckError, "malformed archive"):
                check_friend_lan.check_bundle_dir(tmpdir)

    def test_path_traversal_member_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            self._make_valid_bundle(tmpdir)
            _write_tgz(
                os.path.join(tmpdir, "gnb.tgz"),
                [
                    _reg("../evil", b"x"),
                    _reg("bin/gnb", VALID_GNB),
                ],
            )
            with self.assertRaisesRegex(check_friend_lan.FriendLanCheckError, "path traversal"):
                check_friend_lan.check_bundle_dir(tmpdir)

    def test_oversized_member_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            self._make_valid_bundle(tmpdir)
            with self.assertRaisesRegex(check_friend_lan.FriendLanCheckError, "exceeds size limit"):
                check_friend_lan.check_bundle_dir(tmpdir, max_member_bytes=10)

    def test_oversized_archive_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            self._make_valid_bundle(tmpdir)
            with self.assertRaisesRegex(check_friend_lan.FriendLanCheckError, "exceeds size limit"):
                check_friend_lan.check_bundle_dir(tmpdir, max_archive_bytes=10)

    def test_too_many_members_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            self._make_valid_bundle(tmpdir)
            with self.assertRaisesRegex(check_friend_lan.FriendLanCheckError, "max member limit"):
                check_friend_lan.check_bundle_dir(tmpdir, max_members=1)


if __name__ == "__main__":
    unittest.main()
