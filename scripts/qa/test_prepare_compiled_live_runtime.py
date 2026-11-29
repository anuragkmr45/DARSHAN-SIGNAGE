"""Pure guard tests; simulated stat ownership, no services or private inputs."""
import importlib.util
from pathlib import Path
import stat
import unittest
from unittest.mock import patch
from types import SimpleNamespace

spec = importlib.util.spec_from_file_location('compiled', Path(__file__).with_name('prepare-compiled-live-runtime.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
BACKEND = Path('/etc/darshan/sites/owned-local-live-20261129/private/backend')
TIME = Path('/run/darshan-owned-time/config')


class MountGuards(unittest.TestCase):
    def check(self, path, overrides=None):
        overrides = overrides or {}
        def lstat(value):
            uid, mode = overrides.get(str(value), (0, stat.S_IFDIR | 0o755))
            return SimpleNamespace(st_uid=uid, st_mode=mode)
        with patch.object(Path, 'lstat', lstat):
            module.validate_protected_mount(path, BACKEND)

    def test_exact_node_backend_and_root_time_are_accepted(self):
        self.check(BACKEND, {str(BACKEND): (1000, stat.S_IFDIR | 0o700)})
        self.check(TIME, {str(TIME): (0, stat.S_IFREG | 0o600)})

    def test_backend_exception_does_not_extend_to_other_node_owned_paths(self):
        for path in (BACKEND.parent / 'other', TIME):
            with self.subTest(path=str(path)), self.assertRaises(ValueError):
                self.check(path, {str(path): (1000, stat.S_IFDIR | 0o700)})

    def test_backend_requires_exact_uid_directory_and_0700(self):
        for uid, mode in ((0, stat.S_IFDIR | 0o700), (1000, stat.S_IFDIR | 0o750), (1000, stat.S_IFREG | 0o700)):
            with self.subTest(uid=uid, mode=mode), self.assertRaises(ValueError):
                self.check(BACKEND, {str(BACKEND): (uid, mode)})

    def test_symlink_or_writable_or_nonroot_ancestor_is_rejected(self):
        for uid, mode in ((0, stat.S_IFLNK | 0o777), (0, stat.S_IFDIR | 0o777), (1000, stat.S_IFDIR | 0o700)):
            with self.subTest(uid=uid, mode=mode), self.assertRaises(ValueError):
                self.check(BACKEND, {str(BACKEND): (1000, stat.S_IFDIR | 0o700), str(BACKEND.parent): (uid, mode)})

    def test_broad_or_traversing_mounts_are_rejected(self):
        for path in ('/', '/run', '/etc', '/tmp', '/run/../etc/secret'):
            with self.subTest(path=path), self.assertRaises(ValueError):
                self.check(Path(path))


if __name__ == '__main__':
    unittest.main()
