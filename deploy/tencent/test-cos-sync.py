"""Offline recovery checks for the scheduled COS object synchronization."""
import contextlib
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch


spec = importlib.util.spec_from_file_location('public_sync_fixtures', Path(__file__).with_name('test-public-sync.py'))
fixtures = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixtures)
sync = fixtures.sync


class CosSync(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.plan = self.root / 'plan.json'
        self.receipts = self.root / 'receipts.json'
        self.index = self.root / 'index.json'
        self.store = {}
        self.cos = Mock()
        self.cos.head_object.side_effect = self.store.get
        self.cos.put_file.side_effect = self.put_file
        self.args = SimpleNamespace(plan=self.plan, index=self.index, cos_env='unused',
                                    registered_music=False, bytes_per_second=1 << 20,
                                    s3_source=False, workers=2)

    def put_file(self, key, path, size, mime, checksum):
        data = path.read_bytes()
        self.assertEqual((len(data), hashlib.sha256(data).hexdigest()), (size, checksum))
        self.store[key] = dict(size=size, mime=mime, sha256=checksum)

    def fixture_object(self, name, data=b'abc', *, legacy=False):
        obj = fixtures.object_for(f'tracks/{name}.flac', data)
        sha = hashlib.sha256(data).hexdigest()
        key = f'legacy/{name}.flac' if legacy else f'verified/{sha}/{name}.flac'
        receipt = dict(obj, sha256=sha, localKey=key, cosSynced=True)
        self.store[key] = {'size': len(data), 'mime': obj['mime']}
        if not legacy:
            self.store[key]['sha256'] = sha
        return obj, receipt

    def write_state(self, objects, receipts=(), entries=()):
        sync.atomic_json(self.plan, dict(version=1, objects=list(objects)))
        sync.atomic_json(self.receipts, dict(version=1, objects=list(receipts)))
        sync.atomic_json(self.index, dict(version=1, entries=list(entries)))

    def run_sync(self, replies=(), *, disk_usage=None):
        with patch.object(fixtures.cos_mod.CosClient, 'from_env_file', return_value=self.cos), \
                patch.object(sync.urllib.request, 'urlopen', side_effect=replies) as urlopen, \
                patch.object(sync.shutil, 'disk_usage', side_effect=disk_usage,
                             return_value=SimpleNamespace(free=2**32)), \
                contextlib.redirect_stdout(io.StringIO()):
            code = sync.synchronize(self.args, self.root, self.receipts)
            return code, urlopen.call_count, json.loads(self.receipts.read_bytes())

    def test_rolls_over_all_receipts_without_downloading_healthy_objects(self):
        objects, receipts = zip(*(self.fixture_object(name, legacy=True) for name in ('a', 'b', 'c', 'd', 'e')))
        self.write_state(objects, receipts)
        keys = []
        with patch.object(sync, 'COS_AUDIT_BATCH', 2):
            for _ in range(3):
                self.assertEqual(self.run_sync()[:2], (0, 0))
                keys.append({call.args[0] for call in self.cos.head_object.call_args_list})
                self.cos.head_object.reset_mock()
        self.assertEqual(keys, [{'legacy/a.flac', 'legacy/b.flac'}, {'legacy/c.flac', 'legacy/d.flac'},
                                {'legacy/e.flac', 'legacy/a.flac'}])

    def test_repairs_missing_or_wrong_sha_at_approved_keys(self):
        a, r_a = self.fixture_object('old', legacy=True)
        b, r_b = self.fixture_object('new', b'def')
        self.args.workers = 1
        self.write_state([a, b], [r_a, r_b], [dict(r, sources={'r2': r['url']}) for r in (r_a, r_b)])
        self.store.pop(r_a['localKey'])
        self.store[r_b['localKey']]['sha256'] = '0' * 64
        code, calls, result = self.run_sync([fixtures.response(a, b'abc'), fixtures.response(b, b'def')])
        self.assertEqual((code, calls, result['failures']), (0, 2, []))
        self.assertEqual({call.args[0] for call in self.cos.put_file.call_args_list},
                         {r_a['localKey'], r_b['localKey']})
        self.assertEqual(self.run_sync()[:2], (0, 0))

    def test_retries_failed_override_audit_without_overwriting_it(self):
        a, r_a = self.fixture_object('a')
        b, r_b = self.fixture_object('b')
        sha = hashlib.sha256(b'upgraded-flac').hexdigest()
        approved = dict(r_a, localKey=f'verified/{sha}/a.flac', sha256=sha, size=13, sources={'r2': a['url']})
        self.write_state([a, b], [r_a, r_b], [approved])
        with patch.object(sync, 'COS_AUDIT_BATCH', 1):
            code, calls, result = self.run_sync()
            self.assertEqual((code, calls), (1, 0))
            self.assertIn('COS override needs its approved source bytes', result['failures'][0]['error'])
            code, calls, result = self.run_sync()
            self.assertEqual((code, calls, result['cosAuditAfter']), (1, 0, b['url']))
            self.assertEqual(result['failures'][0]['url'], a['url'])
            self.cos.put_file.assert_not_called()
            self.store[approved['localKey']] = dict(size=13, mime=a['mime'], sha256=sha)
            self.assertEqual(self.run_sync()[:2], (0, 0))

    def test_parallel_downloads_wait_for_reserved_space(self):
        a, _ = self.fixture_object('a')
        b, _ = self.fixture_object('b')
        self.store.clear()
        self.write_state([a, b])
        second_disk_check = threading.Event()
        probes = 0

        def disk_usage(_):
            nonlocal probes
            probes += 1
            if probes == 2:
                second_disk_check.set()
            return SimpleNamespace(free=(64 << 20) + 3)

        def open_source(request, **_):
            self.assertTrue(second_disk_check.wait(timeout=3))
            return fixtures.response(a if request.full_url == a['url'] else b, b'abc')

        code, calls, result = self.run_sync(open_source, disk_usage=disk_usage)
        self.assertEqual((code, calls, result['failures'], probes), (0, 2, [], 3))
        self.assertFalse(list(self.root.glob('*.partial')))

    def test_plan_writer_preserves_previous_cache_and_recovers_invalid_json(self):
        r2 = fixtures.r2
        obj = fixtures.object_for('tracks/test.flac', b'abc')
        value = dict(version=1, objects=[obj], excluded=[])
        self.plan.write_text(json.dumps(value), encoding='utf-8')
        with patch.object(r2, 'public_plan', return_value=value) as inventory, \
                patch.object(r2.os, 'replace', side_effect=OSError('interrupted')):
            with self.assertRaises(OSError):
                r2.refresh_plan(self.plan)
            inventory.assert_called_once_with([obj])
            self.assertEqual(json.loads(self.plan.read_bytes()), value)
            self.assertFalse(list(self.root.glob('.plan.json.*')))
        self.plan.write_text('{', encoding='utf-8')
        with patch.object(r2, 'public_plan', return_value=value) as inventory, contextlib.redirect_stdout(io.StringIO()):
            r2.refresh_plan(self.plan)
            inventory.assert_called_once_with([])
        self.assertEqual(json.loads(self.plan.read_bytes()), value)


if __name__ == '__main__':
    unittest.main()
