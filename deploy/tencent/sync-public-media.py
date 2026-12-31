#!/usr/bin/env python3
"""Explicit public-only plan -> streamed immutable copies and private receipts.

Does not activate an index, modify budgets, publish private uploads or invoke MDX.
Run under an operator-owned directory with a reviewed JSON plan.
"""
import argparse
import itertools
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
        ('admin-runtime-it/', 'stage3-validation/')), 'invalid public key')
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
    parser.add_argument('--root', required=True)
    parser.add_argument('--receipts', required=True)
    parser.add_argument('--bytes-per-second', type=int, default=2097152)
    parser.add_argument('--s3-source', action='store_true')
    parser.add_argument('--registered-music', action='store_true')
    args = parser.parse_args()
    import fcntl
    root = pathlib.Path(args.root).resolve(strict=True)
    receipt_path = pathlib.Path(args.receipts)
    with receipt_path.with_suffix('.lock').open('w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return synchronize(args, root, receipt_path)


def synchronize(args, root, receipt_path):
    plan = json.loads(pathlib.Path(args.plan).read_text(encoding='utf-8'))
    objects = validate_plan(plan)
    require(16384 <= args.bytes_per_second <= 2097152, 'invalid rate')
    previous = json.loads(receipt_path.read_text(encoding='utf-8')) if receipt_path.exists() else {'version': 1, 'objects': []}
    require(previous['version'] == 1, 'unknown receipt version')
    receipts = {o['url']: o for o in previous['objects']}
    require(len(receipts) == len(previous['objects']), 'duplicate receipt URL')
    if args.registered_music:
        index = json.loads((root / '.distribution.json').read_text(encoding='utf-8'))
        require(index['version'] == 1 and index['entries'], 'missing public index')
        approved = {entry['sources']['r2'] for entry in index['entries']}
        objects = [o for o in objects if o['purpose'] != 'music' or o['url'] in approved]
    credentials_cache = None
    failures = []
    reused = 0
    for index, obj in enumerate(objects):
        try:
            old = receipts.get(obj['url'])
            # The common case exits after one lookup, without enumerating the catalog.
            duplicates = (o for o in receipts.values() if o is not old and
                          ((obj.get('sha256') and obj['sha256'] == o['sha256']) or
                           (obj.get('etag') and obj['etag'] == o.get('etag'))))
            match = reusable(root, obj, itertools.chain([old], duplicates))
            if match:
                if match is old and old.get('etag') == obj.get('etag') and old['key'] == obj['key']:
                    reused += 1
                    continue
                public_head(obj, obj.get('etag'))
                receipt = {**obj, 'sha256': match['sha256'], 'localKey': match['localKey'],
                           'evidence': 'verified-dedup-and-public-head'}
            else:
                # Only the next stream needs space. A rename on this volume is free.
                if shutil.disk_usage(root).free < obj['size'] + RESERVE:
                    raise OSError('insufficient free space for new public object plus 1 GiB reserve')
                if args.s3_source:
                    from public_r2_plan import credentials, signed_request, DESTINATIONS
                    if credentials_cache is None:
                        credentials_cache = credentials()
                    bucket = next(b for b, (purpose, host) in DESTINATIONS.items() if purpose == obj['purpose'])
                    source = signed_request(*credentials_cache, 'GET', bucket, obj['key'])
                else:
                    request = urllib.request.Request(obj['url'], headers={
                        'Accept-Encoding': 'identity', 'User-Agent': 'Mozilla/5.0',
                        'Origin': 'https://blog.dcelysion.cn'})
                    source = urllib.request.urlopen(request, timeout=90)
                with source as response:
                    receipt = download(root, obj, response, args)
            receipts[obj['url']] = {**receipt, 'verifiedAtUTC': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}
            print(json.dumps({'completed': index + 1, 'total': len(objects), 'key': obj['key']}), flush=True)
        except Exception as error:
            failures.append({'url': obj['url'], 'error': type(error).__name__ + ': ' + str(error)})
            print(json.dumps(failures[-1]), flush=True)
        atomic_json(receipt_path, {'version': 1, 'objects': list(receipts.values()), 'failures': failures})
    atomic_json(receipt_path, {'version': 1, 'objects': list(receipts.values()), 'failures': failures})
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
