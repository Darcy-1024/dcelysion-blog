#!/usr/bin/env python3
"""Verify COS/CDN delivery before promoting a new registration baseline.

Only the legacy disk-backed edge needs the candidate index installed for checks.
"""
import argparse
import concurrent.futures
import hashlib
import json
import os
import pathlib
import re
import struct
import time
import urllib.parse
import urllib.request
from cos_client import matches_head
from public_r2_plan import credentials, signed_request
from sync_public_media import digest, atomic_json, public_head, require, safe_key, validate_object, verified_path

ORIGINS = ['https://blog.dcelysion.cn', 'https://blog.elysion.moe']
TX = 'https://media-tx.dcelysion.cn/media/objects/'

def request(url, method='HEAD', origin=ORIGINS[0], byte_range=None):
    headers = {'Origin': origin, 'User-Agent': 'Mozilla/5.0', 'Accept-Encoding': 'identity'}
    if byte_range:
        headers['Range'] = byte_range
    return urllib.request.urlopen(urllib.request.Request(url, method=method, headers=headers), timeout=300)

def flac_info(path):
    """Validate real seekpoints against frame offsets; hash only the frame stream."""
    with path.open('rb') as stream:
        require(stream.read(4) == b'fLaC', 'invalid FLAC')
        info = table = None
        while True:
            header = stream.read(4)
            require(len(header) == 4, 'truncated FLAC metadata')
            kind = header[0] & 127
            size = int.from_bytes(header[1:], 'big')
            if kind == 0:
                require(info is None and size == 34, 'invalid STREAMINFO')
                info = stream.read(size)
            elif kind == 3:
                require(table is None and size % 18 == 0, 'invalid SEEKTABLE')
                table = stream.read(size)
            else:
                stream.seek(size, 1)
            if header[0] & 128:
                break
        start = stream.tell()
        require(info and len(info) == 34 and start < path.stat().st_size, 'invalid FLAC metadata')
        total = int.from_bytes(info[10:18], 'big') & ((1 << 36) - 1)
        points = 0
        previous = offset = -1
        for sample, position, count in struct.iter_unpack('>QQH', table or b''):
            if sample == 2**64 - 1:
                previous = sample
                continue
            require(sample > previous and position > offset and count > 0 and
                    (not total or sample + count <= total) and position < path.stat().st_size - start,
                    'invalid FLAC seekpoint')
            stream.seek(start + position)
            require(stream.read(2) in (b'\xff\xf8', b'\xff\xf9'), 'seekpoint is not a frame')
            previous, offset = sample, position
            points += 1
        stream.seek(start)
        frames = hashlib.sha256()
        for chunk in iter(lambda: stream.read(65536), b''):
            frames.update(chunk)
        return (info[10:], frames.digest()), points


def validate_upgrade(root, old, new):
    require(new['mime'] == old['mime'] == 'audio/flac' and new['key'] == old['key'],
            'immutable public URL changed')
    path = verified_path(root, old['localKey'])
    require(path.stat().st_size == old['size'] and digest(path) == old['sha256'], 'legacy file mismatch')
    before, old_points = flac_info(path)
    after, new_points = flac_info(verified_path(root, new['localKey']))
    require(before == after and old_points == 0 and new_points > 0, 'not a verified seektable upgrade')


def payloads(candidate, retained):
    public = {k: v for k, v in candidate.items() if k not in ('tencentOverrides', 'aliasRevisions')}
    public['entries'] = [{k: v for k, v in e.items() if k != 'localKey'} for e in candidate['entries']]
    private = {**candidate, 'retained': retained} if retained else candidate
    def encode(value):
        return (json.dumps(value, ensure_ascii=False, separators=(',', ':')) + '\n').encode()
    private_bytes, public_bytes = encode(private), encode(public)
    require(len(candidate['entries']) + len(retained) <= 5000 and
            len(private_bytes) <= 6 * 1024 * 1024 and len(public_bytes) <= 4 * 1024 * 1024,
            'distribution limit exceeded')
    return private_bytes, public_bytes


def alias_window(old, local):
    """Bound URL aliases, not immutable media or the operator's historical records."""
    current = local.get('scannedRevision')
    if not current:
        return old.get('aliasRevisions')
    require(re.fullmatch('[a-f0-9]{40}', current), 'invalid site revision')
    previous = old.get('aliasRevisions')
    if previous is None:
        # Migrate from the append-only local plan. SHA lexical order is not release order.
        deployed = {alias['revision'] for e in old['entries'] for alias in e.get('aliases', [])}
        previous = [o['aliasRevision'] for o in reversed(local['objects']) if o.get('aliasRevision') in deployed]
    return list(dict.fromkeys([current, *previous]))[:3]


def indexed_flacs(old, entries):
    # Only carry forward reviewed mappings. Never infer the existence of an R2 object.
    indexed = {}
    for entry in entries:
        item = old.get('r2Indexed', {}).get(entry['id'])
        if item is None:
            continue
        sha = entry['sha256']
        suffix = sha + '/' + entry['key'].removeprefix('tracks/')
        key = 'tracks/seektable-v1/' + suffix
        require(entry['mime'] == 'audio/flac' and entry['variant'] == 'original'
                and re.fullmatch(r'tracks/[a-zA-Z0-9._~-]+\.flac', entry['key'])
                and entry['sources']['r2'] == 'https://music.dcelysion.cn/' + entry['key']
                and entry['sources']['tencent'] == TX + 'verified/' + suffix
                and item['key'] == key and item['sha256'] == sha and item['size'] == entry['size'],
                'inconsistent indexed FLAC')
        indexed[entry['id']] = {'key': key, 'sha256': sha, 'size': entry['size']}
    return indexed


def candidates(root, old, receipts, local, registered_music, cos_mode=False):
    require(old['version'] == receipts['version'] == local['version'] == 1 and
            not receipts.get('failures'), 'incomplete or incompatible input')
    approved = {e['sources']['r2']: e for e in old['entries']}
    overrides = dict(old.get('tencentOverrides', {}))
    require(not registered_music or approved, 'empty active index')
    unique = {}
    revisions = alias_window(old, local)
    aliases = {url: [a for a in entry.get('aliases', []) if not revisions or a['revision'] in revisions]
               for url, entry in approved.items()}
    # Keep deployed aliases plus the current build. Never import the entire crawl history.
    for obj in receipts['objects'] + local['objects']:
        if registered_music and obj['purpose'] == 'music' and obj['url'] not in approved:
            continue
        validate_object(obj)
        url = obj['url']
        prior = unique.setdefault(url, obj)
        require(all(prior[k] == obj[k] for k in ('sha256', 'size', 'mime', 'key')), 'conflicting records')
        if obj.get('alias') and obj.get('aliasRevision') == local.get('scannedRevision'):
            alias = {'url': obj['alias'], 'revision': obj['aliasRevision']}
            if alias not in aliases.setdefault(url, []):
                aliases[url].append(alias)
    require(approved.keys() <= unique.keys(), 'missing previously registered route')
    seen_aliases = {}
    paths = {}
    entries = []
    retained = list(old.get('retained', []))
    for url, obj in unique.items():
        previous = approved.get(url)
        preserved_override = cos_mode and previous is not None and previous['id'] in overrides
        if not cos_mode:
            target = verified_path(root, obj['localKey'])
            require(target.stat().st_size == obj['size'] and digest(target) == obj['sha256'], 'receipt mismatch')
        identity = hashlib.sha256(url.encode()).hexdigest()[:24]
        entry = {'id': 'public-' + identity, 'variant': 'preview' if '/_previews/' in obj['key'] else 'original',
                 'key': obj['key'], 'localKey': obj['localKey'], 'sha256': obj['sha256'],
                 'size': obj['size'], 'mime': obj['mime'], 'defaultUrl': url,
                 'sources': {'r2': url, 'tencent': TX + urllib.parse.quote(obj['localKey'], safe='/')}}
        if url.endswith('covers/nights-crown-of-flowers-e6d348b6.webp'):
            entry['id'] = 'live-music-cover'
        if url.endswith('/_previews/d20-d30ec649-w1200-dd91e8df.avif'):
            entry['id'] = 'live-gallery-preview'
        if aliases.get(url):
            require(len(aliases[url]) <= 100, 'alias limit')
            for alias in aliases[url]:
                path = alias['url']
                key = (alias['revision'], path)
                require(re.fullmatch('[a-f0-9]{40}', key[0]) and len(path) <= 2048 and
                        re.fullmatch(r'/[a-zA-Z0-9_~./%-]+', path) and '..' not in path and
                        safe_key(urllib.parse.unquote(path[1:], errors='strict')) and
                        seen_aliases.setdefault(key, obj['sha256']) == obj['sha256'], 'invalid alias')
            entry['aliases'] = sorted(aliases[url], key=lambda a: (a['revision'], a['url']))
        if previous:
            entry['id'] = previous['id']
            if preserved_override:
                override = overrides[previous['id']]
                require(previous['mime'] == obj['mime'] == 'audio/flac' and
                        all(override[k] == previous[k] for k in ('sha256', 'size')),
                        'invalid FLAC override')
                entry['sha256'] = previous['sha256']
                entry['size'] = previous['size']
                entry['localKey'] = previous['localKey']
                entry['sources']['tencent'] = previous['sources']['tencent']
            elif previous['sha256'] == obj['sha256']:
                require(previous['mime'] == obj['mime'] and previous['size'] == obj['size'], 'changed metadata')
                entry['sources']['tencent'] = previous['sources']['tencent']
                if cos_mode and previous.get('localKey'):
                    entry['localKey'] = previous['localKey']
            else:
                require(not cos_mode, 'unapproved immutable public URL change')
                validate_upgrade(root, previous, entry)
                retained.append(previous)
        entries.append(entry)
    for entry in entries + retained:
        fingerprint = (entry['sha256'], entry['size'], entry['mime'])
        tx = entry['sources']['tencent']
        require(tx.startswith(TX) and paths.setdefault(tx, fingerprint) == fingerprint, 'conflicting Tencent path')
    entries.sort(key=lambda e: e['sources']['r2'])
    indexed = indexed_flacs(old, entries)
    identity = {'entries': entries, 'r2Indexed': indexed} if indexed else entries
    snapshot = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
    candidate = {'version': 1, 'snapshot': 'public-' + snapshot, 'entries': entries,
                 'probe': {'id': 'live-music-cover', 'variant': 'original'}}
    if not cos_mode:
        candidate['capacityUrl'] = 'https://media-tx.dcelysion.cn/media/capacity'
    if overrides:
        candidate['tencentOverrides'] = overrides
    if indexed:
        candidate['r2Indexed'] = indexed
    if revisions and cos_mode:
        candidate['aliasRevisions'] = revisions
    return candidate, retained


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--root')
    parser.add_argument('--index')
    parser.add_argument('--cos-env')
    parser.add_argument('--receipts', required=True)
    parser.add_argument('--local-plan')
    parser.add_argument('--report', required=True)
    parser.add_argument('--manifest-out', required=True)
    parser.add_argument('--registered-music', action='store_true')
    parser.add_argument('--check-only', action='store_true')
    args = parser.parse_args()
    if not __debug__:
        raise RuntimeError('delivery validation requires Python assertions')
    cos = None
    if args.cos_env:
        from cos_client import CosClient
        cos = CosClient.from_env_file(args.cos_env)
    root = pathlib.Path(args.root).resolve(strict=True) if args.root else None
    if not cos and root is None:
        parser.error('--root is required unless --cos-env is set')
    report_path = pathlib.Path(args.report)
    index = pathlib.Path(args.index) if args.index else (root / '.distribution.json')
    previous = index.read_bytes()
    old = json.loads(previous)
    receipts = json.loads(pathlib.Path(args.receipts).read_bytes())
    local = json.loads(pathlib.Path(args.local_plan).read_bytes()) if args.local_plan else {'version': 1, 'objects': []}
    candidate, retained = candidates(root, old, receipts, local, args.registered_music, cos_mode=cos is not None)
    entries = candidate['entries']
    private_payload, payload = payloads(candidate, retained)
    if args.check_only:
        print(json.dumps({'snapshot': candidate['snapshot'], 'entries': len(entries), 'retained': len(retained),
                          'privateBytes': len(private_payload), 'publicBytes': len(payload)}))
        return
    # A cached public origin may still expose the pre-upgrade object.
    current_hashes = {e['sources']['r2']: e['sha256'] for e in old['entries']}
    override_urls = {e['sources']['r2'] for e in old['entries'] if e['id'] in candidate.get('tencentOverrides', {})}
    for obj in receipts['objects']:
        if obj['url'] in current_hashes and current_hashes[obj['url']] != obj['sha256'] and obj['url'] not in override_urls:
            public_head(obj, obj.get('etag'))
    backup = report_path.with_suffix('.index-before.json')
    if not backup.exists():
        backup.write_bytes(previous)
        backup.chmod(0o600)
    cache_control = 'public, max-age=180, stale-while-revalidate=120'
    saved_report = json.loads(report_path.read_text(encoding='utf-8')) if report_path.exists() else {}
    if (saved_report.get('snapshot') == candidate['snapshot'] and saved_report.get('published')
            and old.get('retained', []) == retained
            and pathlib.Path(args.manifest_out).is_file()
            and pathlib.Path(args.manifest_out).read_bytes() == payload
            and saved_report.get('cacheControl') == cache_control
            and old.get('snapshot') == candidate['snapshot']):
        print(json.dumps({'unchanged': True, 'snapshot': candidate['snapshot']}))
        return
    prior_gets = saved_report.get('getSampleChecks', [])
    checked_gets = list(prior_gets)
    def install_index(data):
        temporary = index.with_name(index.name + '.next')
        temporary.write_bytes(data)
        temporary.chmod(0o600 if cos is not None else 0o644)
        os.replace(temporary, index)

    require(index.read_bytes() == previous, 'concurrent index edit')
    if cos is None:
        install_index(private_payload)
    published = False
    validations = []
    try:
        if cos is not None:
            # A pre-migration crash may have left an unverified index on disk.
            # Only reuse entries attested by the last successful publication.
            trusted = (saved_report.get('published') is True and old.get('snapshot')
                       and saved_report.get('snapshot') == old['snapshot'])
            old_by_url = {e['sources']['r2']: e for e in old['entries']} if trusted else {}
            probe_id = candidate['probe']['id']
            to_verify = [
                e for e in entries
                if e['id'] == probe_id
                or e['sources']['r2'] not in old_by_url
                or any(old_by_url[e['sources']['r2']].get(k) != e.get(k) for k in ('sha256', 'size', 'mime'))
                or old_by_url[e['sources']['r2']]['sources']['tencent'] != e['sources']['tencent']
            ]
            def verify_cos_entry(entry):
                cos_head = cos.head_object(entry['localKey'])
                require(matches_head(cos_head, size=entry['size'], mime=entry['mime'], sha256=entry['sha256']),
                        f'COS object missing or mismatch: {entry["localKey"]}')
                with request(entry['sources']['tencent']) as head:
                    assert head.status == 200
                    assert int(head.headers['Content-Length']) == entry['size']
                    assert head.headers.get_content_type() == entry['mime']
                    assert head.headers.get('Access-Control-Allow-Origin') in ('*', ORIGINS[0])
                rec = {'id': entry['id'], 'head': 200, 'size': entry['size'], 'mime': entry['mime']}
                if entry['mime'].startswith(('audio/', 'video/')):
                    for start, end in [(0, min(4095, entry['size'] - 1)), (max(0, entry['size'] - 4096), entry['size'] - 1)]:
                        with request(entry['sources']['tencent'], 'GET', byte_range=f'bytes={start}-{end}') as part:
                            assert part.status == 206 and part.headers['Content-Range'] == f'bytes {start}-{end}/{entry["size"]}'
                            assert part.read() == cos.get_range(entry['localKey'], start, end)
                    rec['prefixAndSuffixRange'] = 206
                return rec

            with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
                done_count = 0
                for rec in pool.map(verify_cos_entry, to_verify):
                    validations.append(rec)
                    done_count += 1
                    if done_count % 50 == 0 or done_count == len(to_verify):
                        print(json.dumps({'headVerified': done_count, 'total': len(to_verify)}), flush=True)
            sample_pool = to_verify
        else:
            # An older edge ignores retained. Fail before publishing in that case.
            for entry in retained:
                time.sleep(0.6)
                with request(entry['sources']['tencent']) as head:
                    require(head.status == 200 and int(head.headers['Content-Length']) == entry['size']
                            and head.headers.get_content_type() == entry['mime'], 'legacy path unavailable')
            for i, entry in enumerate(entries):
                # One request per second stays below the existing Nginx ingress policy.
                time.sleep(0.6)
                with request(entry['sources']['tencent']) as head:
                    assert head.status == 200
                    assert int(head.headers['Content-Length']) == entry['size']
                    assert head.headers.get_content_type() == entry['mime']
                    assert head.headers.get('Access-Control-Allow-Origin') in ('*', ORIGINS[0])
                validations.append({'id': entry['id'], 'head': 200, 'size': entry['size'], 'mime': entry['mime']})
                if entry['mime'].startswith(('audio/', 'video/')):
                    filename = root / entry['localKey']
                    for start, end in [(0, min(4095, entry['size'] - 1)), (max(0, entry['size'] - 4096), entry['size'] - 1)]:
                        time.sleep(0.6)
                        with request(entry['sources']['tencent'], 'GET', byte_range=f'bytes={start}-{end}') as part:
                            assert part.status == 206 and part.headers['Content-Range'] == f'bytes {start}-{end}/{entry["size"]}'
                            with filename.open('rb') as expected:
                                expected.seek(start)
                                assert part.read() == expected.read(end - start + 1)
                    validations[-1]['prefixAndSuffixRange'] = 206
                print(json.dumps({'headVerified': i + 1, 'total': len(entries)}), flush=True)
            sample_pool = entries
        samples = {}
        for e in sample_pool:
            for label in ('smallest', 'largest'):
                key = (e['mime'], label)
                if key not in samples or (e['size'] < samples[key]['size'] if label == 'smallest' else e['size'] > samples[key]['size']):
                    samples[key] = e
        samples = {e['id']: e for e in samples.values()}.values()
        for entry in samples:
            check = {'sha256': entry['sha256'], 'size': entry['size'], 'mime': entry['mime'], 'url': entry['sources']['tencent']}
            if check in prior_gets:
                continue
            for origin in ORIGINS[:1]:
                time.sleep(0.15 if cos is not None else 0.6)
                with request(entry['sources']['tencent'], 'GET', origin) as response:
                    sha = hashlib.sha256()
                    total = 0
                    for chunk in iter(lambda: response.read(65536), b''):
                        total += len(chunk)
                        sha.update(chunk)
                    assert total == entry['size'] and sha.hexdigest() == entry['sha256']
                    assert response.headers.get('Access-Control-Allow-Origin') in ('*', origin)
            for origin in ORIGINS:
                time.sleep(0.15 if cos is not None else 0.6)
                with request(entry['sources']['tencent'], 'HEAD', origin) as head:
                    assert head.status == 200 and head.headers.get('Access-Control-Allow-Origin') in ('*', origin)
                if entry['mime'].startswith(('audio/', 'video/')):
                    time.sleep(0.15 if cos is not None else 0.6)
                    with request(entry['sources']['tencent'], 'GET', origin, 'bytes=0-0') as response:
                        assert response.status == 206 and len(response.read()) == 1
                        assert response.headers['Content-Range'] == 'bytes 0-0/' + str(entry['size'])
            print(json.dumps({'getVerified': entry['id'], 'size': entry['size']}), flush=True)
            checked_gets.append(check)
        endpoint, access, secret = credentials()
        if cos is not None:
            require(index.read_bytes() == previous, 'concurrent index edit')
        with signed_request(endpoint, access, secret, 'PUT', 'dcelysion-admin-public',
                            'media-routing/distribution-v1.json', data=payload,
                            mime='application/json', cache_control=cache_control) as response:
            assert response.status == 200
        published = True
        if cos is not None:
            # A crash before promotion merely repeats verification on the next run.
            install_index(private_payload)
        pathlib.Path(args.manifest_out).write_bytes(payload)
        atomic_json(report_path, {'version': 1, 'snapshot': candidate['snapshot'], 'entries': len(entries),
                                 'bytes': sum(e['size'] for e in entries), 'heads': validations,
                                 'getSampleChecks': checked_gets, 'cacheControl': cache_control,
                                 'getSampleIds': list({e['id'] for e in samples}), 'published': True})
    except Exception:
        if published:
            raise  # Never orphan an already published route after a local reporting failure.
        if cos is None:
            install_index(previous)
        raise

if __name__ == '__main__':
    main()
