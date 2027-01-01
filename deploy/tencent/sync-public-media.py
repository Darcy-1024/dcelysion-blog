#!/usr/bin/env python3
"""Explicit public-only plan -> streamed immutable copies and private receipts.

Does not activate an index, modify budgets, publish private uploads or invoke MDX.
Run under an operator-owned directory with a reviewed JSON plan.
"""
import argparse
import bisect
import concurrent.futures
import contextlib
import itertools
import threading
import re
import tempfile
import hashlib
import json
import os
import pathlib
import shutil
import time
import urllib.parse
import urllib.request

HOSTS = {'article': 'admin-media.dcelysion.cn', 'gallery': 'gallery.dcelysion.cn',
         'wallpaper': 'wallpapers.dcelysion.cn', 'music': 'music.dcelysion.cn'}
RESERVE = 1 << 30
COS_AUDIT_BATCH = 32


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def safe_key(key):
    return (isinstance(key, str) and 0 < len(key) <= 1024
            and all(part not in ('', '.', '..') for part in key.split('/'))
            and not re.search(r'[\x00-\x1f\x7f\\:?#]', key))


def validate_object(obj):
    key, purpose, mime = obj['key'], obj['purpose'], obj['mime']
    require(safe_key(key) and purpose in HOSTS and not key.startswith(
        ('admin-runtime-it/', 'stage3-validation/', 'tracks/seektable-v1/')), 'invalid public key')
    expected = 'https://' + HOSTS[purpose] + '/' + urllib.parse.quote(key, safe='/')
    require(obj['url'] == expected, 'unexpected public URL')
    require(type(obj['size']) is int and 0 < obj['size'] < 2**53, 'invalid size')
    if 'etag' in obj:
        require(isinstance(obj['etag'], str) and 0 < len(obj['etag']) <= 256, 'invalid ETag')
    if 'sha256' in obj:
        require(re.fullmatch('[a-f0-9]{64}', obj['sha256']), 'invalid SHA-256')
    sidecars = {'application/octet-stream': ('motion/', '.bin'),
                'application/ttml+xml': ('lyrics/', '.ttml'), 'text/plain': ('lyrics/', '.lrc')}
    if mime in sidecars:
        prefix, extension = sidecars[mime]
        require(purpose == 'music' and key.startswith(prefix) and key.endswith(extension), 'invalid sidecar')
    else:
        require(len(mime) <= 128 and re.fullmatch(r'(?:image|audio|video)/[\w.+-]+', mime), 'invalid MIME')


def validate_plan(plan):
    objects = plan['objects']
    require(type(plan['version']) is int and plan['version'] == 1 and
            isinstance(objects, list) and len(objects) <= 5000, 'invalid plan')
    seen = set()
    for obj in objects:
        validate_object(obj)
        require(obj['localKey'] == obj['purpose'] + '/' + obj['key'] and
                obj['url'] not in seen, 'ambiguous plan')
        seen.add(obj['url'])
    return objects


def verified_path(root, key):
    require(safe_key(key), 'invalid local path')
    path = root / key
    require(path.resolve() == path and not path.is_symlink(), 'unsafe local path')
    return path


def reusable(root, obj, candidates):
    for old in candidates:
        if not old or old['size'] != obj['size'] or old['mime'] != obj['mime']:
            continue
        sha = old['sha256']
        if obj.get('sha256') and obj['sha256'] != sha:
            continue
        same = old['url'] == obj['url']
        etag = obj.get('etag') or ''
        if not obj.get('sha256') and not (etag and etag == old.get('etag')):
            continue
        try:
            path = verified_path(root, old['localKey'])
            if not path.is_file() or path.stat().st_size != obj['size'] or digest(path) != sha:
                continue
            if not same and not etag:
                continue
            if not same and not obj.get('sha256'):
                # Multipart ETags are opaque. Never infer byte identity from length.
                if not re.fullmatch('[0-9a-f]{32}', etag):
                    continue
                with path.open('rb') as stream:
                    checksum = hashlib.md5(usedforsecurity=False)
                    for chunk in iter(lambda: stream.read(65536), b''):
                        checksum.update(chunk)
                    if checksum.hexdigest() != etag:
                        continue
            allow_verified_traversal(root, path, sha)
            return old
        except (OSError, ValueError):
            continue
    return None


def public_head(obj, etag):
    req = urllib.request.Request(obj['url'], method='HEAD', headers={
        'Origin': 'https://blog.dcelysion.cn', 'User-Agent': 'Mozilla/5.0'})
    with urllib.request.urlopen(req, timeout=60) as head:
        require(head.url == obj['url'] and head.status == 200 and
                int(head.headers['Content-Length']) == obj['size'] and
                head.headers.get_content_type() == obj['mime'] and
                etag and head.headers.get('ETag', '').strip('"') == etag, 'public HEAD mismatch')


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(65536), b''):
            h.update(chunk)
    return h.hexdigest()

def allow_verified_traversal(root, target, checksum):
    # systemd UMask=0077 also affects mkdir. The unprivileged edge can read
    # a 0644 file only if it can traverse both content-addressed directories.
    parent = root / 'verified' / checksum
    if target.parent != parent:
        return
    require(parent.resolve(strict=True) == parent and target.is_file() and not target.is_symlink(), 'unsafe verified target')
    for directory in (parent.parent, parent):
        mode = directory.stat().st_mode & 0o777
        if mode & 0o011 != 0o011:
            directory.chmod(mode | 0o011)

def atomic_json(path, value):
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    temporary.chmod(0o600)
    os.replace(temporary, path)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('plan')
    parser.add_argument('--root')
    parser.add_argument('--receipts', required=True)
    parser.add_argument('--bytes-per-second', type=int, default=2097152)
    parser.add_argument('--s3-source', action='store_true')
    parser.add_argument('--registered-music', action='store_true')
    parser.add_argument('--cos-env')
    parser.add_argument('--index')
    parser.add_argument('--workers', type=int, default=0)
    args = parser.parse_args()
    if not args.cos_env and not args.root:
        parser.error('--root is required unless --cos-env is set')
    import fcntl
    receipt_path = pathlib.Path(args.receipts)
    root = pathlib.Path(args.root).resolve(strict=True) if args.root else receipt_path.parent.resolve(strict=True)
    with receipt_path.with_suffix('.lock').open('w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return synchronize(args, root, receipt_path)


def reusable_cos(cos, obj, candidates, approved, audit, approved_health):
    from cos_client import matches_head

    for old in candidates:
        if not old or old['size'] != obj['size'] or old['mime'] != obj['mime']:
            continue
        sha = old['sha256']
        if obj.get('sha256') and obj['sha256'] != sha:
            continue
        same = old['url'] == obj['url']
        etag = obj.get('etag') or ''
        if not obj.get('sha256') and not (etag and etag == old.get('etag')):
            continue
        if same:
            if old.get('cosSynced') and not audit:
                return old
            target = approved or old
            healthy = approved_health if approved_health is not None else matches_head(
                cos.head_object(target['localKey']), size=target['size'], mime=target['mime'], sha256=target['sha256'])
            if healthy:
                return {**old, 'cosSynced': True}
            if approved:
                # Restore only from a source with exactly the approved bytes.
                require(approved['sha256'] == sha and approved['size'] == obj['size']
                        and approved['mime'] == obj['mime'], 'COS override needs its approved source bytes')
                return None
        if not same and not etag:
            continue
        if not same and not obj.get('sha256') and not re.fullmatch('[0-9a-f]{32}', etag):
            continue
        if not same and approved:
            continue  # A different object's copy cannot restore an approved route.
        if not same and matches_head(cos.head_object(old['localKey']),
                                    size=obj['size'], mime=obj['mime'], sha256=sha):
            return {**old, 'cosSynced': True}
    return None


def download_to_cos(staging, cos, obj, response, args, approved, repair_approved):
    from cos_client import matches_head

    require(response.status == 200 and (args.s3_source or response.url == obj['url']) and
            response.headers.get_content_type() == obj['mime'] and
            int(response.headers['Content-Length']) == obj['size'], 'source mismatch')
    etag = response.headers.get('ETag', '').strip('"')
    require(not obj.get('etag') or obj['etag'] == etag, 'source changed after inventory')
    sha = hashlib.sha256()
    size = 0
    started = time.monotonic()
    stream = tempfile.NamedTemporaryFile(dir=staging, prefix='.sync-', suffix='.partial', delete=False)
    temporary = pathlib.Path(stream.name)
    try:
        with stream:
            for chunk in iter(lambda: response.read(65536), b''):
                size += len(chunk)
                require(size <= obj['size'], 'oversized download')
                sha.update(chunk)
                stream.write(chunk)
                wait = size / args.bytes_per_second - (time.monotonic() - started)
                if wait > 0:
                    time.sleep(wait)
        checksum = sha.hexdigest()
        require(size == obj['size'] and checksum == obj.get('sha256', checksum), 'download integrity')
        if args.s3_source:
            public_head(obj, etag)
        local_key = 'verified/' + checksum + '/' + pathlib.PurePosixPath(obj['key']).name
        approved_bytes = (approved and approved['sha256'] == checksum and approved['size'] == size
                          and approved['mime'] == obj['mime'])
        require(not repair_approved or approved_bytes, 'COS override needs its approved source bytes')
        if approved_bytes:
            local_key = approved['localKey']
        require(safe_key(local_key), 'invalid COS key')
        if not matches_head(cos.head_object(local_key), size=size, mime=obj['mime'], sha256=checksum):
            cos.put_file(local_key, temporary, size, obj['mime'], checksum)
            verified = cos.head_object(local_key)
            require(matches_head(verified, size=size, mime=obj['mime'], sha256=checksum)
                    and verified.get('sha256') == checksum, 'COS target mismatch')
        return {**obj, 'sha256': checksum, 'etag': etag, 'cosSynced': True,
                'evidence': 's3-complete-get-and-cos-put' if args.s3_source else 'public-complete-get-and-cos-put',
                'localKey': local_key}
    finally:
        temporary.unlink(missing_ok=True)


def synchronize(args, root, receipt_path):
    plan = json.loads(pathlib.Path(args.plan).read_text(encoding='utf-8'))
    objects = validate_plan(plan)
    cos = None
    if getattr(args, 'cos_env', None):
        from cos_client import CosClient, matches_head
        cos = CosClient.from_env_file(args.cos_env)
    max_rate = 20971520 if cos else 2097152
    require(16384 <= args.bytes_per_second <= max_rate, 'invalid rate')
    previous = json.loads(receipt_path.read_text(encoding='utf-8')) if receipt_path.exists() else {'version': 1, 'objects': []}
    require(previous['version'] == 1, 'unknown receipt version')
    receipts = {o['url']: o for o in previous['objects']}
    require(len(receipts) == len(previous['objects']), 'duplicate receipt URL')
    index_path = pathlib.Path(args.index) if getattr(args, 'index', None) else (root / '.distribution.json')
    approved_by_url = {}
    if index_path.is_file():
        index_data = json.loads(index_path.read_text(encoding='utf-8'))
        if index_data.get('version') == 1 and index_data.get('entries'):
            approved_by_url = {entry['sources']['r2']: entry for entry in index_data['entries']}
    if args.registered_music:
        require(approved_by_url, 'missing public index')
        objects = [o for o in objects if o['purpose'] != 'music' or o['url'] in approved_by_url]
    credentials_cache = None
    cred_lock = threading.Lock()
    failures = []
    reused = 0
    workers = args.workers if getattr(args, 'workers', 0) > 0 else (12 if cos else 1)
    initial_receipts = dict(receipts)
    initial_receipt_list = list(initial_receipts.values())
    cursor = previous.get('cosAuditAfter', '')
    audit_urls = set()
    next_cursor = cursor
    if cos:
        eligible = sorted(obj['url'] for obj in objects if initial_receipts.get(obj['url'], {}).get('cosSynced'))
        start = bisect.bisect_right(eligible, cursor)
        batch = (eligible[start:] + eligible[:start])[:COS_AUDIT_BATCH]
        audit_urls.update(batch)
        audit_urls.update(item['url'] for item in previous.get('failures', []))
        if batch:
            next_cursor = batch[-1]

    staging = threading.Condition()
    reserved = 0

    @contextlib.contextmanager
    def stage_space(size):
        nonlocal reserved
        reserve = (64 << 20) if cos else RESERVE
        with staging:
            while shutil.disk_usage(root).free < reserved + size + reserve:
                if not reserved:
                    raise OSError('insufficient free space for new public object plus reserve')
                staging.wait()
            reserved += size
        try:
            yield
        finally:
            with staging:
                reserved -= size
                staging.notify_all()

    def get_s3_credentials():
        nonlocal credentials_cache
        with cred_lock:
            if credentials_cache is None:
                from public_r2_plan import credentials
                credentials_cache = credentials()
            return credentials_cache

    def process_one(index_obj):
        idx, obj = index_obj
        old = initial_receipts.get(obj['url'])
        approved = approved_by_url.get(obj['url'])
        duplicates = (o for o in initial_receipt_list if o is not old and
                      ((obj.get('sha256') and obj['sha256'] == o['sha256']) or
                       (obj.get('etag') and obj['etag'] == o.get('etag'))))
        approved_health = None
        if cos:
            audit = obj['url'] in audit_urls
            if audit and approved:
                approved_health = matches_head(cos.head_object(approved['localKey']), size=approved['size'],
                                               mime=approved['mime'], sha256=approved['sha256'])
            match = reusable_cos(cos, obj, itertools.chain([old], duplicates), approved, audit, approved_health)
        else:
            match = reusable(root, obj, itertools.chain([old], duplicates))
        if match:
            same_old = old is not None and match['url'] == old['url'] and match.get('etag') == obj.get('etag') and match['key'] == obj['key']
            if same_old and (not cos or old.get('cosSynced')):
                return ('reused', idx, obj, None)
            if same_old and cos:
                return ('reused_mark', idx, obj, {**old, 'cosSynced': True})
            public_head(obj, obj.get('etag'))
            receipt = {**obj, 'sha256': match['sha256'], 'localKey': match['localKey'],
                       'evidence': 'verified-dedup-and-cos-head' if cos else 'verified-dedup-and-public-head'}
            if cos:
                receipt['cosSynced'] = True
            return ('done', idx, obj, receipt)
        with stage_space(obj['size']):
            if args.s3_source:
                from public_r2_plan import signed_request, DESTINATIONS
                bucket = next(b for b, (purpose, host) in DESTINATIONS.items() if purpose == obj['purpose'])
                source = signed_request(*get_s3_credentials(), 'GET', bucket, obj['key'])
            else:
                request = urllib.request.Request(obj['url'], headers={
                    'Accept-Encoding': 'identity', 'User-Agent': 'Mozilla/5.0',
                    'Origin': 'https://blog.dcelysion.cn'})
                source = urllib.request.urlopen(request, timeout=90)
            with source as response:
                if cos:
                    receipt = download_to_cos(root, cos, obj, response, args, approved, approved_health is False)
                else:
                    receipt = download(root, obj, response, args)
        return ('done', idx, obj, receipt)

    def save_receipts(audit_after):
        value = {'version': 1, 'objects': list(receipts.values()), 'failures': failures}
        if cos:
            value['cosAuditAfter'] = audit_after
        atomic_json(receipt_path, value)

    completed_since_flush = 0
    if workers > 1 and cos:
        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
            future_map = {pool.submit(process_one, (i, o)): (i, o) for i, o in enumerate(objects)}
            for fut in concurrent.futures.as_completed(future_map):
                idx, obj = future_map[fut]
                try:
                    status, _, _, rec = fut.result()
                    if status == 'reused':
                        reused += 1
                    elif status == 'reused_mark':
                        receipts[obj['url']] = rec
                        reused += 1
                    else:
                        receipts[obj['url']] = {**rec, 'verifiedAtUTC': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}
                        completed_since_flush += 1
                        print(json.dumps({'completed': idx + 1, 'total': len(objects), 'key': obj['key']}), flush=True)
                except Exception as error:
                    failures.append({'url': obj['url'], 'error': type(error).__name__ + ': ' + str(error)})
                    print(json.dumps(failures[-1]), flush=True)
                    completed_since_flush += 1
                if completed_since_flush >= 25:
                    save_receipts(cursor)
                    completed_since_flush = 0
    else:
        for index, obj in enumerate(objects):
            try:
                status, _, _, rec = process_one((index, obj))
                if status == 'reused':
                    reused += 1
                    continue
                if status == 'reused_mark':
                    receipts[obj['url']] = rec
                    reused += 1
                    continue
                receipts[obj['url']] = {**rec, 'verifiedAtUTC': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}
                print(json.dumps({'completed': index + 1, 'total': len(objects), 'key': obj['key']}), flush=True)
            except Exception as error:
                failures.append({'url': obj['url'], 'error': type(error).__name__ + ': ' + str(error)})
                print(json.dumps(failures[-1]), flush=True)
            save_receipts(cursor)
    save_receipts(next_cursor)
    print(json.dumps({'reused': reused, 'total': len(objects), 'failed': len(failures)}))
    return 1 if failures else 0


def download(root, obj, response, args):
    require(response.status == 200 and (args.s3_source or response.url == obj['url']) and
            response.headers.get_content_type() == obj['mime'] and
            int(response.headers['Content-Length']) == obj['size'], 'source mismatch')
    etag = response.headers.get('ETag', '').strip('"')
    require(not obj.get('etag') or obj['etag'] == etag, 'source changed after inventory')
    sha = hashlib.sha256()
    size = 0
    started = time.monotonic()
    stream = tempfile.NamedTemporaryFile(dir=root, prefix='.sync-', suffix='.partial', delete=False)
    temporary = pathlib.Path(stream.name)
    try:
        with stream:
            for chunk in iter(lambda: response.read(65536), b''):
                size += len(chunk)
                require(size <= obj['size'], 'oversized download')
                sha.update(chunk)
                stream.write(chunk)
                wait = size / args.bytes_per_second - (time.monotonic() - started)
                if wait > 0:
                    time.sleep(wait)
        checksum = sha.hexdigest()
        require(size == obj['size'] and checksum == obj.get('sha256', checksum), 'download integrity')
        if args.s3_source:
            public_head(obj, etag)
        target = verified_path(root, 'verified/' + checksum + '/' + pathlib.PurePosixPath(obj['key']).name)
        target.parent.mkdir(parents=True, exist_ok=True)
        if not target.exists():
            temporary.chmod(0o644)
            os.replace(temporary, target)
        require(target.stat().st_size == size and digest(target) == checksum, 'immutable target mismatch')
        allow_verified_traversal(root, target, checksum)
        return {**obj, 'sha256': checksum, 'etag': etag,
                'evidence': 's3-complete-get-and-public-head' if args.s3_source else 'public-complete-get',
                'localKey': target.relative_to(root).as_posix()}
    finally:
        temporary.unlink(missing_ok=True)


if __name__ == '__main__':
    raise SystemExit(main())
