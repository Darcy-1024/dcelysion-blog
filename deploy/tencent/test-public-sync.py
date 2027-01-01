"""Offline operator regressions. No credentials, network or actual recordings."""
import contextlib
from email.message import Message
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from urllib.parse import quote


def load(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name.replace('_', '-') + '.py'))
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


r2 = load('public_r2_plan')
cos_mod = load('cos_client')
sync = load('sync_public_media')
site = load('sync_published_site_media')
register = load('register_public_media')


def object_for(key, data):
    return dict(key=key, size=len(data), mime='audio/flac', purpose='music', localKey='music/' + key,
                url='https://music.dcelysion.cn/' + quote(key), etag=hashlib.md5(data).hexdigest())


def response(obj, data):
    result = io.BytesIO(data)
    result.headers = Message()
    result.headers['Content-Length'] = str(obj['size'])
    result.headers['Content-Type'] = obj['mime']
    result.headers['ETag'] = obj['etag']
    result.url = obj['url']
    result.status = 200
    return result


def fake_flac(points=b'', frames=b'\xff\xf8fixture'):
    info = bytearray(34)
    info[10:18] = ((44100 << 44) | 4096).to_bytes(8, 'big')
    header = b'fLaC' + (b'\0' if points else b'\x80') + b'\0\0\x22' + info
    if points:
        header += b'\x83' + len(points).to_bytes(3, 'big') + points
    return header + frames


class Operator(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.receipts = self.root / 'receipts.json'
        self.plan = self.root / 'plan.json'
        self.data = b'fixture'
        self.obj = object_for('tracks/天空 1.flac', self.data)
        self.lock = SimpleNamespace(flock=lambda *args: None, LOCK_EX=1, LOCK_NB=2)

    def run_sync(self, objects, free, replies=(), flags=()):
        sync.atomic_json(self.plan, dict(version=1, objects=objects))
        argv = ['sync_public_media.py', str(self.plan), '--root', str(self.root),
                '--receipts', str(self.receipts), *flags]
        with patch.object(sys, 'argv', argv), patch.dict(sys.modules, fcntl=self.lock), \
                patch.object(sync.shutil, 'disk_usage', side_effect=[SimpleNamespace(free=n) for n in free]), \
                patch.object(sync.urllib.request, 'urlopen', side_effect=replies) as request, \
                contextlib.redirect_stdout(io.StringIO()):
            code = sync.main()
            return code, request.call_args_list, json.loads(self.receipts.read_bytes())

    def save(self, data):
        sha = hashlib.sha256(data).hexdigest()
        key = 'verified/' + sha + '/天空 1.flac'
        path = self.root / key
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return dict(object_for(self.obj['key'], data), localKey=key, sha256=sha)

    def test_exact_capacity_incremental_resume_and_unicode(self):
        obj = self.obj
        other = object_for('tracks/二.flac', b'2')
        code, calls, report = self.run_sync([obj, other], [sync.RESERVE + len(self.data), sync.RESERVE],
                                             [response(obj, self.data)])
        self.assertEqual((code, len(calls), len(report['objects'])), (1, 1, 1))
        self.assertIn('insufficient', report['failures'][0]['error'])
        code, calls, report = self.run_sync([obj, other], [sync.RESERVE + 1], [response(other, b'2')])
        self.assertEqual((code, len(calls), len(report['objects']), report['failures']), (0, 1, 2, []))
        self.assertEqual(self.run_sync([obj, other], [], flags=['--s3-source'])[:2], (0, []))

    def test_reuse_requires_verified_bytes_and_public_head(self):
        old = self.save(self.data)
        sync.atomic_json(self.receipts, dict(version=1, objects=[old]))
        second = object_for('tracks/alias.flac', self.data)
        code, calls, report = self.run_sync([second], [], [response(second, b'')])
        self.assertEqual((code, calls[0].args[0].method), (0, 'HEAD'))
        self.assertEqual(report['objects'][1]['localKey'], old['localKey'])
        (self.root / old['localKey']).write_bytes(b'corrupt')
        code, calls, report = self.run_sync([self.obj], [sync.RESERVE])
        self.assertEqual((code, calls), (1, []))
        self.assertIn('insufficient', report['failures'][0]['error'])

    def test_untrusted_duplicate_and_stream_failures(self):
        for data in [b'short', b'too-long', b'changed']:
            obj = dict(self.obj, sha256=hashlib.sha256(self.data).hexdigest())
            code, _, report = self.run_sync([obj], [2**32], [response(obj, data)])
            self.assertEqual((code, report['objects']), (1, []))
            self.assertFalse(list(self.root.glob('*.partial')))
        old = self.save(self.data)
        sync.atomic_json(self.receipts, dict(version=1, objects=[old]))
        bad = dict(self.obj, sha256='0' * 64)
        self.assertEqual(self.run_sync([bad], [0])[0], 1)
        self.assertEqual(self.run_sync([dict(self.obj, mime='audio/mpeg')], [0])[0], 1)

    def test_reject_invalid_plan_before_io(self):
        for changes in [dict(size=True), dict(size=0), dict(url=self.obj['url']+'?x=1'),
                        dict(localKey='../escape'), dict(purpose='article'), dict(sha256='bad'),
                        dict(mime='application/octet-stream'), dict(mime='text/html')]:
            with self.assertRaises(ValueError):
                self.run_sync([dict(self.obj, **changes)], [])
        with self.assertRaises(ValueError):
            self.run_sync([self.obj, self.obj], [])
        for key, mime in [('lyrics/词.ttml','application/ttml+xml'), ('motion/动.bin','application/octet-stream'),
                          ('lyrics/a.lrc','text/plain')]:
            sync.validate_object(dict(object_for(key, b'x'), mime=mime))
        for key in ['../a', 'x//a', 'x\\b', '/abs', 'admin-runtime-it/test']:
            with self.assertRaises(ValueError):
                sync.validate_object(object_for(key, b'x'))
        parser = site.Images()
        parser.feed('<img src="/图 片.png"><img src="/%E5%9B%BE%20%E7%89%87.png">')
        self.assertEqual(parser.urls, {quote('/图 片.png')})

    def test_seektable_upgrade_and_private_compatibility(self):
        old = self.save(fake_flac())
        point = struct.pack('>QQH', 0, 0, 4096)
        new = self.save(fake_flac(point))
        blank = dict(version=1, entries=[])
        local = dict(version=1, objects=[])
        previous, _ = register.candidates(self.root, blank, dict(version=1, objects=[old]), local, False)
        other = object_for('tracks/extra.flac', b'x')
        result, retained = register.candidates(self.root, previous, dict(version=1, objects=[new, other]), local, True)
        self.assertEqual(retained, previous['entries'])
        self.assertEqual(len(result['entries']), 1)
        self.assertEqual(result['entries'][0]['sha256'], new['sha256'])
        private, public = register.payloads(result, retained)
        self.assertIn('retained', json.loads(private))
        self.assertNotIn(b'retained', public)
        self.assertNotIn(b'localKey', public)
        self.assertIn('%20', result['entries'][0]['sources']['tencent'])
        for invalid in [fake_flac(point, b'\xff\xf8changed'), fake_flac(point * 2),
                        fake_flac(struct.pack('>QQH', 0, 5, 4096)), fake_flac(b'\xff' * 18)]:
            with self.assertRaises(ValueError):
                register.validate_upgrade(self.root, old, self.save(invalid))
        with self.assertRaises(ValueError):
            register.payloads(dict(result, snapshot='x' * 2**22), retained)
        with self.assertRaises(ValueError):
            register.payloads(result, retained * 5000)


    def test_register_cli_checks_metadata_and_rolls_back_before_publication(self):
        old = self.save(fake_flac())
        fresh = self.save(fake_flac(struct.pack('>QQH', 0, 0, 4096)))
        previous, _ = register.candidates(self.root, dict(version=1, entries=[]),
                                          dict(version=1, objects=[old]), dict(version=1, objects=[]), False)
        index = self.root / '.distribution.json'
        sync.atomic_json(index, previous)
        before = index.read_bytes()
        sync.atomic_json(self.receipts, dict(version=1, objects=[fresh]))
        report = self.root / 'report.json'
        public = self.root / 'public.json'
        argv = ['register-public-media.py', '--root', str(self.root), '--receipts', str(self.receipts),
                '--manifest-out', str(public), '--report', str(report), '--registered-music']
        with patch.object(sys, 'argv', argv + ['--check-only']), contextlib.redirect_stdout(io.StringIO()), \
                patch.object(register, 'request') as http, patch.object(register, 'public_head') as head:
            register.main()
            http.assert_not_called()
            head.assert_not_called()
        self.assertEqual(index.read_bytes(), before)
        self.assertFalse(report.exists())
        with patch.object(sys, 'argv', argv), patch.object(register, 'public_head') as head, \
                patch.object(register.time, 'sleep'), patch.object(register, 'signed_request') as publish, \
                patch.object(register, 'request', side_effect=OSError('legacy unavailable')):
            with self.assertRaisesRegex(OSError, 'legacy unavailable'):
                register.main()
            head.assert_called_once_with(fresh, fresh['etag'])
            publish.assert_not_called()
        self.assertEqual(index.read_bytes(), before)
        self.assertFalse(public.exists())

    def test_registered_music_filter_and_failing_public_head(self):
        other = object_for('tracks/new.flac', self.data)
        sync.atomic_json(self.root / '.distribution.json', dict(version=1, entries=[{'sources': {'r2': self.obj['url']}}]))
        saved = self.save(self.data)
        sync.atomic_json(self.receipts, dict(version=1, objects=[saved]))
        self.assertEqual(self.run_sync([self.obj, other], [], flags=['--registered-music'])[:2], (0, []))
        head = response(other, b'')
        head.url = 'https://invalid.test/'
        code, _, report = self.run_sync([other], [], [head])
        self.assertEqual(code, 1)
        self.assertEqual(report['objects'], [saved])
        self.assertIn('HEAD mismatch', report['failures'][0]['error'])

    def test_s3_stream_is_verified_before_rename_and_retry(self):
        bad = response(self.obj, b'')
        bad.status = 404
        with patch.object(r2, 'credentials', return_value=('endpoint', 'access', 'secret')), \
                patch.object(r2, 'signed_request', side_effect=[response(self.obj, self.data), response(self.obj, self.data)]):
            code, _, report = self.run_sync([self.obj], [2**32], [bad], ['--s3-source'])
            self.assertEqual((code, report['objects']), (1, []))
            self.assertFalse(list(self.root.glob('*.partial')))
            self.assertFalse((self.root / 'verified').exists())
            code, _, report = self.run_sync([self.obj], [2**32], [response(self.obj, b'')], ['--s3-source'])
            self.assertEqual(code, 0)
            self.assertEqual(report['objects'][0]['sha256'], hashlib.sha256(self.data).hexdigest())

    def test_public_and_private_byte_limits_are_inclusive(self):
        def at_size(length):
            base = dict(version=1, entries=[], snapshot='')
            delta = length - len(register.payloads(base, [])[1])
            return dict(base, snapshot='x' * delta)
        self.assertEqual(len(register.payloads(at_size(2**22), [])[1]), 2**22)
        with self.assertRaises(ValueError):
            register.payloads(at_size(2**22 + 1), [])
        candidate = dict(version=1, entries=[])
        private = [{'localKey': ''}]
        delta = 6 * 1024 * 1024 - len(register.payloads(candidate, private)[0])
        private[0]['localKey'] = 'x' * delta
        self.assertEqual(len(register.payloads(candidate, private)[0]), 6 * 1024 * 1024)
        private[0]['localKey'] += 'x'
        with self.assertRaises(ValueError):
            register.payloads(candidate, private)


    def test_site_entry_point_reuses_inventory_across_revisions(self):
        revision = 'c' * 40
        key = 'images/天空 1.png'
        alias = '/' + quote(key)
        data = b'image'
        obj = self.save(data)
        obj.update(alias=alias, aliasRevision='d' * 40, mime='image/png', purpose='article')
        sync.atomic_json(self.plan, dict(version=1, objects=[obj], scannedRevision='d' * 40))
        inventory = dict(schema=1, deploymentEligible=True, sourceRevision=revision,
                         objects=[dict(key=key, size=len(data), mime='image/png', sha256=obj['sha256'])])
        def fetch(url, limit):
            self.assertEqual(url, site.ORIGIN + '/__route/public-media.json')
            return json.dumps(inventory).encode(), 'application/json'
        with patch.object(sys, 'argv', ['site', str(self.root), str(self.plan)]), \
                patch.object(site, 'version', return_value=revision), patch.object(site, 'fetch', side_effect=fetch), \
                patch.object(site, 'credentials') as credentials:
            site.main()
            site.main()
            credentials.assert_not_called()
        result = json.loads(self.plan.read_bytes())
        self.assertEqual(len(result['objects']), 2)
        self.assertEqual(result['objects'][1]['aliasRevision'], revision)
        self.assertEqual(result['scannedRevision'], revision)

    def test_site_crawl_only_for_missing_inventory(self):
        revision = 'a' * 40
        missing = site.urllib.error.HTTPError('inventory', 404, 'not found', {}, None)
        with patch.object(sys, 'argv', ['site', str(self.root), str(self.plan)]), \
                patch.object(site, 'version', return_value=revision), patch.object(site, 'fetch') as fetch, \
                patch.object(site, 'crawl_legacy_images') as crawl:
            fetch.return_value = (b'{"schema":1,"sourceRevision":"wrong"}', 'application/json')
            with self.assertRaises(AssertionError):
                site.main()
            crawl.assert_not_called()
            self.assertFalse(self.plan.exists())
            fetch.side_effect = missing
            site.main()
            crawl.assert_called_once()

    def test_revision_window_is_bounded_and_rollbacks_keep_aliases(self):
        obj = self.save(self.data)
        old = dict(version=1, entries=[])
        history = []
        revisions = [c * 40 for c in 'cfabe']
        for revision in revisions:
            history.append(dict(obj, alias='/same.png', aliasRevision=revision))
            old, _ = register.candidates(None, old, dict(version=1, objects=[]),
                                         dict(version=1, objects=history, scannedRevision=revision), False, True)
        self.assertEqual(old['aliasRevisions'], revisions[-3:][::-1])
        self.assertNotIn('aliasRevisions', json.loads(register.payloads(old, [])[1]))
        self.assertEqual(len(old['entries'][0]['aliases']), 3)
        old.pop('aliasRevisions')  # Migration from an old index, not SHA lexical order.
        new, _ = register.candidates(None, old, dict(version=1, objects=[]),
                                     dict(version=1, objects=history, scannedRevision=revisions[0]), False, True)
        self.assertEqual(new['aliasRevisions'], [revisions[0], revisions[-1], revisions[-2]])
        self.assertEqual({a['revision'] for a in new['entries'][0]['aliases']}, set(new['aliasRevisions']))

    def test_cos_interruption_never_promotes_unverified_index(self):
        obj = self.save(self.data)
        index = self.root / 'index.json'
        report = self.root / 'report.json'
        public = self.root / 'public.json'
        sync.atomic_json(index, dict(version=1, entries=[], snapshot='old'))
        sync.atomic_json(report, dict(snapshot='old', published=True))
        sync.atomic_json(self.receipts, dict(version=1, objects=[obj]))
        before = index.read_bytes()
        argv = ['register', '--cos-env', 'fake', '--index', str(index), '--receipts', str(self.receipts),
                '--manifest-out', str(public), '--report', str(report)]
        with patch.object(sys, 'argv', argv), patch.object(cos_mod.CosClient, 'from_env_file') as client, \
                patch.object(register, 'signed_request') as publish, patch.object(register, 'request') as http:
            client.return_value.head_object.side_effect = KeyboardInterrupt()
            with self.assertRaises(KeyboardInterrupt):
                register.main()
            self.assertEqual(index.read_bytes(), before)
            client.return_value.head_object.side_effect = None
            client.return_value.head_object.return_value = dict(size=obj['size'], mime=obj['mime'], sha256='f' * 64)
            with self.assertRaisesRegex(ValueError, 'COS object missing or mismatch'):
                register.main()
            http.assert_not_called()
            publish.assert_not_called()
            self.assertEqual(index.read_bytes(), before)
            self.assertFalse(public.exists())

    def test_cos_publish_retry_and_unchanged_fast_path(self):
        obj = dict(self.save(self.data), mime='image/webp')
        index, report, public = (self.root / name for name in ('index.json', 'report.json', 'public.json'))
        sync.atomic_json(index, dict(version=1, entries=[], snapshot='old'))
        sync.atomic_json(self.receipts, dict(version=1, objects=[obj]))
        argv = ['register', '--cos-env', 'fake', '--index', str(index), '--receipts', str(self.receipts),
                '--manifest-out', str(public), '--report', str(report)]

        def delivery(*_):
            reply = response(obj, self.data)
            reply.headers['Access-Control-Allow-Origin'] = '*'
            return reply

        def put(*args, **kwargs):
            self.assertEqual(json.loads(index.read_bytes())['snapshot'], 'old')
            self.assertNotIn(b'localKey', kwargs['data'])
            if publish.call_count == 1:
                raise OSError('interrupted PUT')
            return response(obj, b'')

        with patch.object(sys, 'argv', argv), patch.object(cos_mod.CosClient, 'from_env_file') as client, \
                patch.object(register, 'credentials', return_value=('endpoint', 'id', 'secret')), \
                patch.object(register, 'signed_request', side_effect=put) as publish, \
                patch.object(register, 'request', side_effect=delivery), patch.object(register.time, 'sleep'), \
                contextlib.redirect_stdout(io.StringIO()):
            client.return_value.head_object.return_value = obj
            with self.assertRaisesRegex(OSError, 'interrupted PUT'):
                register.main()
            self.assertFalse(report.exists())
            register.main()
            self.assertEqual(json.loads(index.read_bytes())['snapshot'], json.loads(public.read_bytes())['snapshot'])
            self.assertTrue(json.loads(report.read_bytes())['published'])
            register.main()
            self.assertEqual(client.return_value.head_object.call_count, 2)
            self.assertEqual(publish.call_count, 2)

    def test_scheduled_entry_point_stops_on_sync_failure(self):
        coordinator = load('refresh_public_media')
        coordinator.BASE = self.root
        coordinator.COS_ENV = self.root / 'missing-cos.env'
        with patch.dict(sys.modules, fcntl=self.lock), patch.object(subprocess, 'run') as run:
            with self.assertRaisesRegex(RuntimeError, 'COS configuration'):
                coordinator.main()
            run.assert_not_called()
            coordinator.COS_ENV.touch()
            (self.root / 'distribution-index.json').touch()
            coordinator.main()
            self.assertEqual(run.call_count, 4)
            for step in (1, 3):
                command = run.call_args_list[step].args[0]
                self.assertIn('--registered-music', command)
                self.assertIn('--cos-env', command)
        with patch.dict(sys.modules, fcntl=self.lock), \
                patch.object(subprocess, 'run', side_effect=[None, subprocess.CalledProcessError(1, 'sync')]) as run:
            with self.assertRaises(subprocess.CalledProcessError):
                coordinator.main()
            self.assertEqual(run.call_count, 2)
            self.assertIn('--registered-music', run.call_args.args[0])

    def test_cos_v5_signature_and_sync_without_local_retention(self):
        auth = cos_mod.cos_v5_authorization(
            'ak-test', 'sk-test', 'PUT', '/media/objects/verified/abc/天空 1.flac',
            {'Host': 'bucket.cos-internal.ap-shanghai.tencentcos.cn', 'Content-Type': 'audio/flac'},
            now=1700000000,
        )
        self.assertIn('q-sign-algorithm=sha1&q-ak=ak-test', auth)
        self.assertIn('q-header-list=content-type;host', auth)

        store = {}
        class FakeCos:
            def head_object(self, local_key):
                return store.get(local_key)
            def put_file(self, local_key, file_path, size, mime, sha256, cache_control='public, max-age=31536000, immutable'):
                body = Path(file_path).read_bytes()
                assert len(body) == size
                store[local_key] = {'size': size, 'mime': mime, 'etag': hashlib.md5(body).hexdigest(), 'sha256': sha256, 'body': body}
                return store[local_key]['etag']
            def put_bytes(self, local_key, data, mime, sha256, cache_control='public, max-age=31536000, immutable'):
                store[local_key] = {'size': len(data), 'mime': mime, 'etag': hashlib.md5(data).hexdigest(), 'sha256': sha256, 'body': data}
                return store[local_key]['etag']
            def get_range(self, local_key, start, end):
                return store[local_key]['body'][start:end + 1]

        fake_cos = FakeCos()
        cos_env = self.root / 'cos.env'
        cos_env.write_text('COS_ENDPOINT=https://example.invalid\nCOS_SECRET_ID=a\nCOS_SECRET_KEY=b\n', encoding='utf-8')
        sync.atomic_json(self.plan, dict(version=1, objects=[self.obj]))
        argv = ['sync_public_media.py', str(self.plan), '--cos-env', str(cos_env),
                '--root', str(self.root), '--receipts', str(self.receipts)]
        with patch.object(sys, 'argv', argv), patch.dict(sys.modules, fcntl=self.lock), \
                patch.object(cos_mod.CosClient, 'from_env_file', return_value=fake_cos), \
                patch.object(sync.shutil, 'disk_usage', return_value=SimpleNamespace(free=2**32)), \
                patch.object(sync.urllib.request, 'urlopen', side_effect=[response(self.obj, self.data)]), \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(sync.main(), 0)
        # Zero permanent files left on disk
        self.assertFalse((self.root / 'verified').exists())
        self.assertFalse(list(self.root.glob('*.partial')))
        rec = json.loads(self.receipts.read_bytes())
        self.assertTrue(rec['objects'][0]['cosSynced'])
        self.assertEqual(len(store), 1)
        # Second run reuses without downloading
        with patch.object(sys, 'argv', argv), patch.dict(sys.modules, fcntl=self.lock), \
                patch.object(cos_mod.CosClient, 'from_env_file', return_value=fake_cos), \
                patch.object(sync.urllib.request, 'urlopen', side_effect=AssertionError('should not fetch')), \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(sync.main(), 0)

    def test_register_cos_mode_omits_capacity_url_and_preserves_overrides(self):
        old_data = b'old-flac-bytes'
        override_data = b'seektable-flac-bytes'
        old_sha = hashlib.sha256(old_data).hexdigest()
        ov_sha = hashlib.sha256(override_data).hexdigest()
        probe_data = b'probe-cover'
        probe_sha = hashlib.sha256(probe_data).hexdigest()
        probe_obj = dict(
            key='covers/nights-crown-of-flowers-e6d348b6.webp', size=len(probe_data), mime='image/webp',
            purpose='music', localKey=f'verified/{probe_sha}/nights-crown-of-flowers-e6d348b6.webp',
            url='https://music.dcelysion.cn/covers/nights-crown-of-flowers-e6d348b6.webp',
            sha256=probe_sha, etag=hashlib.md5(probe_data).hexdigest(), cosSynced=True,
        )
        flac_obj = dict(
            key='tracks/test.flac', size=len(old_data), mime='audio/flac', purpose='music',
            localKey=f'verified/{old_sha}/test.flac', url='https://music.dcelysion.cn/tracks/test.flac',
            sha256=old_sha, etag=hashlib.md5(old_data).hexdigest(), cosSynced=True,
        )
        old_index = {
            'version': 1, 'snapshot': 'public-old',
            'probe': {'id': 'live-music-cover', 'variant': 'original'},
            'tencentOverrides': {'public-flac': {'sha256': ov_sha, 'size': len(override_data)}},
            'entries': [
                {
                    'id': 'live-music-cover', 'variant': 'original', 'key': probe_obj['key'],
                    'localKey': probe_obj['localKey'], 'sha256': probe_sha, 'size': len(probe_data),
                    'mime': 'image/webp', 'defaultUrl': probe_obj['url'],
                    'sources': {'r2': probe_obj['url'], 'tencent': register.TX + probe_obj['localKey']},
                },
                {
                    'id': 'public-flac', 'variant': 'original', 'key': flac_obj['key'],
                    'localKey': f'verified/{ov_sha}/test.flac', 'sha256': ov_sha, 'size': len(override_data),
                    'mime': 'audio/flac', 'defaultUrl': flac_obj['url'],
                    'sources': {'r2': flac_obj['url'], 'tencent': register.TX + f'verified/{ov_sha}/test.flac'},
                },
            ],
        }
        cand, retained = register.candidates(
            None, old_index, {'version': 1, 'objects': [probe_obj, flac_obj]}, {'version': 1, 'objects': []},
            registered_music=False, cos_mode=True,
        )
        self.assertNotIn('capacityUrl', cand)
        self.assertEqual(retained, [])
        flac_entry = next(e for e in cand['entries'] if e['id'] == 'public-flac')
        self.assertEqual(flac_entry['sha256'], ov_sha)
        self.assertEqual(flac_entry['size'], len(override_data))
        self.assertIn('public-flac', cand['tencentOverrides'])
        self.assertNotIn('tencentOverrides', json.loads(register.payloads(cand, [])[1]))
        indexed = dict(key=f'tracks/seektable-v1/{ov_sha}/test.flac', sha256=ov_sha, size=len(override_data))
        old_index['r2Indexed'] = {'public-flac': {**indexed, 'privateNote': 'never expose'}}
        inputs = (None, old_index, dict(version=1, objects=[probe_obj, flac_obj]), dict(version=1, objects=[]))
        updated, _ = register.candidates(*inputs, registered_music=True, cos_mode=True)
        self.assertEqual(json.loads(register.payloads(updated, [])[1])['r2Indexed'], {'public-flac': indexed})
        self.assertNotEqual(cand['snapshot'], updated['snapshot'])
        old_index['r2Indexed']['public-flac']['key'] = 'tracks/unverified.flac'
        with self.assertRaisesRegex(ValueError, 'indexed FLAC'):
            register.candidates(*inputs, registered_music=True, cos_mode=True)
        old_index.pop('tencentOverrides')
        with self.assertRaisesRegex(ValueError, 'immutable public URL change'):
            register.candidates(*inputs, registered_music=True, cos_mode=True)


if __name__ == '__main__':
    unittest.main()
