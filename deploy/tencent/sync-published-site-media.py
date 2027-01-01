#!/usr/bin/env python3
"""Import only self-hosted images actually referenced by the public blog.

Use the release inventory; crawl HTML only for legacy releases without it. Never reads repository drafts,
admin/private uploads or third-party media. Mutable aliases bind to its revision.
"""
import argparse
import hashlib
import json
import os
import pathlib
import re
import shutil
import sys
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from cos_client import matches_head
from public_r2_plan import credentials, signed_request
from sync_public_media import RESERVE, allow_verified_traversal, atomic_json, digest, require, safe_key, verified_path

ORIGIN = 'https://blog.dcelysion.cn'
EXT = re.compile(r'\.(avif|webp|png|jpg|jpeg|gif|svg|ico)$', re.I)

def fetch(url, limit):
    # Sitemaps may contain Unicode, while public HTML may already use escapes.
    url = urllib.parse.quote(url, safe=':/%~-._')
    request = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0', 'Origin': ORIGIN, 'Accept-Encoding': 'identity'})
    with urllib.request.urlopen(request, timeout=90) as response:
        assert response.url == url and response.status == 200
        data = response.read(limit + 1)
        assert len(data) <= limit
        return data, response.headers.get_content_type()

def version():
    data, _ = fetch(ORIGIN + '/__route/version.json', 8192)
    result = json.loads(data)
    revision = result['sourceRevision']
    assert result['deploymentEligible'] is True and result['buildProvenance'] == 'github-actions'
    assert re.fullmatch('[a-f0-9]{40}', revision)
    return revision

class Images(HTMLParser):
    def __init__(self):
        super().__init__()
        self.urls = set()
    def handle_starttag(self, tag, attrs):
        if tag not in ('img', 'source', 'video', 'a', 'link'):
            return
        for key, value in attrs:
            if not value or key not in ('src', 'srcset', 'data-media-src', 'data-media-srcset', 'data-src', 'data-lazy-src', 'poster', 'href'):
                continue
            for candidate in value.split(',') if 'srcset' in key else [value]:
                path = candidate.strip()
                if not path:
                    continue
                url = urllib.parse.urlsplit(urllib.parse.urljoin(ORIGIN, path.split()[0] if 'srcset' in key else path))
                if url.scheme != 'https' or url.netloc != 'blog.dcelysion.cn' or url.query or url.fragment:
                    continue
                if not EXT.search(url.path) or url.path.startswith(('/vndb-covers/', '/images/external/', '/pio/')):
                    continue
                decoded = urllib.parse.unquote(url.path, errors='strict')
                require(safe_key(decoded[1:]) and '..' not in decoded and
                        not re.search(r'%(2f|5c)', url.path, re.I), 'invalid image path')
                if not decoded.startswith(('/vndb-covers/', '/images/external/', '/pio/')):
                    self.urls.add(urllib.parse.quote(decoded, safe='/'))

def reuse_site_image(root, prior, expected, revision, cos=None):
    if not expected or not prior:
        return None
    if any(prior.get(k) != expected.get(k) for k in ('sha256', 'size', 'mime')):
        return None
    if cos is not None:
        if prior.get('cosSynced'):
            return {**prior, 'aliasRevision': revision}
        head = cos.head_object(prior['localKey'])
        if not matches_head(head, size=expected['size'], mime=expected['mime'], sha256=expected['sha256']):
            return None
        return {**prior, 'aliasRevision': revision, 'cosSynced': True}
    target = verified_path(root, prior['localKey'])
    if not target.is_file() or target.stat().st_size != expected['size'] or digest(target) != expected['sha256']:
        return None
    allow_verified_traversal(root, target, prior['sha256'])
    return {**prior, 'aliasRevision': revision}


def crawl_legacy_images(parser):
    pages = {ORIGIN + '/'}
    sitemaps = [ORIGIN + '/sitemap-index.xml']
    visited = set()
    while sitemaps:
        url = sitemaps.pop()
        if url in visited:
            continue
        visited.add(url)
        require(len(visited) <= 500, 'sitemap limit')
        data, _ = fetch(url, 1048576)
        doc = ET.fromstring(data)
        for loc in doc.iter('{http://www.sitemaps.org/schemas/sitemap/0.9}loc'):
            location = loc.text
            parts = urllib.parse.urlsplit(location)
            require(parts.scheme == 'https' and parts.netloc == 'blog.dcelysion.cn' and
                    not parts.query and not parts.fragment, 'untrusted sitemap location')
            if doc.tag.endswith('sitemapindex'):
                sitemaps.append(location)
            else:
                pages.add(location)
        assert len(pages) <= 500
    for page in sorted(pages):
        data, mime = fetch(page, 2097152)
        assert mime == 'text/html'
        parser.feed(data.decode('utf-8'))
    dynamic_bytes, _ = fetch(ORIGIN + '/api/dynamic.json', 2097152)
    for dynamic in json.loads(dynamic_bytes):
        for image in dynamic.get('images', []):
            for key, value in [('src', image.get('src')), ('src', image.get('preview', {}).get('src')),
                               ('srcset', image.get('preview', {}).get('srcSet'))]:
                if value:
                    parser.handle_starttag('img', [(key, value)])


def main():
    if not __debug__:
        raise RuntimeError('inventory validation requires Python assertions')
    parser_cli = argparse.ArgumentParser()
    parser_cli.add_argument('root', nargs='?')
    parser_cli.add_argument('output')
    parser_cli.add_argument('--cos-env')
    cli = parser_cli.parse_args()
    cos = None
    if cli.cos_env:
        from cos_client import CosClient
        cos = CosClient.from_env_file(cli.cos_env)
    root = pathlib.Path(cli.root).resolve(strict=True) if cli.root else None
    if not cos and root is None:
        parser_cli.error('root is required unless --cos-env is set')
    output = pathlib.Path(cli.output)
    old = json.loads(output.read_bytes()) if output.exists() else {'version': 1, 'objects': []}
    require(old['version'] == 1, 'unknown site plan version')
    revision = version()
    if old.get('scannedRevision') == revision:
        return
    parser = Images()
    expected = {}
    try:
        inventory_bytes, inventory_mime = fetch(ORIGIN + '/__route/public-media.json', 1048576)
        inventory = json.loads(inventory_bytes)
        assert inventory_mime == 'application/json' and inventory['schema'] == 1
        assert inventory['sourceRevision'] == revision and inventory['deploymentEligible'] is True
        assert len(inventory['objects']) <= 5000
        for obj in inventory['objects']:
            alias = '/' + urllib.parse.quote(obj['key'], safe='/')
            assert EXT.search(alias) and not alias.startswith(('/vndb-covers/', '/images/external/', '/pio/')) and '..' not in alias
            require(safe_key(obj['key']) and len(alias) <= 2048 and alias not in expected and
                    re.fullmatch('[a-f0-9]{64}', obj['sha256']) and obj['mime'].startswith('image/') and
                    type(obj['size']) is int and 0 < obj['size'] <= 25000000, 'invalid public inventory entry')
            expected[alias] = obj
            parser.urls.add(alias)
    except urllib.error.HTTPError as error:
        if error.code != 404:
            raise
        crawl_legacy_images(parser)
    assert len(parser.urls) <= 2000
    source_credentials = None
    objects = list(old['objects'])
    latest = {o.get('alias'): o for o in objects}
    known_urls = {o['url'] for o in objects}
    completed = {o.get('alias') for o in objects if o.get('aliasRevision') == revision}
    for alias in sorted(parser.urls):
        if alias in completed:
            continue
        match = reuse_site_image(root, latest.get(alias), expected.get(alias), revision, cos=cos)
        if match:
            objects.append(match)
            continue
        data, mime = fetch(ORIGIN + alias, 25000000)
        assert mime.startswith('image/')
        checksum = hashlib.sha256(data).hexdigest()
        if alias in expected:
            assert checksum == expected[alias]['sha256'] and len(data) == expected[alias]['size'] and mime == expected[alias]['mime']
        name = urllib.parse.unquote(pathlib.PurePosixPath(alias).name, errors='strict')
        assert '/' not in name and '\\' not in name and '..' not in name and EXT.search(name)
        local_key = 'verified/' + checksum + '/' + name
        if cos is not None:
            existing = cos.head_object(local_key)
            if existing is None:
                cos.put_bytes(local_key, data, mime, checksum)
                existing = cos.head_object(local_key)
            require(matches_head(existing, size=len(data), mime=mime, sha256=checksum), 'COS site image mismatch')
        else:
            target = root / local_key
            assert target.resolve() == target and target.is_relative_to(root)
            target.parent.mkdir(parents=True, exist_ok=True)
            if target.exists():
                assert hashlib.sha256(target.read_bytes()).hexdigest() == checksum
            else:
                if shutil.disk_usage(root).free < len(data) + RESERVE:
                    raise OSError('insufficient free space for site image plus reserve')
                temporary = target.with_suffix('.site-partial')
                stream = temporary.open('xb')
                try:
                    with stream:
                        stream.write(data)
                    temporary.chmod(0o644)
                    os.replace(temporary, target)
                finally:
                    temporary.unlink(missing_ok=True)
            allow_verified_traversal(root, target, checksum)
        key = 'site-assets/' + checksum + '/' + name
        r2_url = 'https://admin-media.dcelysion.cn/' + urllib.parse.quote(key, safe='/')
        if r2_url not in known_urls:
            if source_credentials is None:
                source_credentials = credentials()
            with signed_request(*source_credentials, 'PUT', 'dcelysion-admin-public', key, data=data, mime=mime) as response:
                assert response.status == 200
            known_urls.add(r2_url)
        record = {'purpose': 'article', 'key': key, 'url': r2_url, 'localKey': local_key,
                  'sha256': checksum, 'size': len(data), 'mime': mime,
                  'alias': alias, 'aliasRevision': revision, 'evidence': 'published-site-complete-get'}
        if cos is not None:
            record['cosSynced'] = True
        objects.append(record)
        del data
        # Persist progress, but scannedRevision is committed only after a stable full pass.
        atomic_json(output, {'version': 1, 'objects': objects})
        print(json.dumps({'siteAlias': alias, 'revision': revision}), flush=True)
    assert version() == revision, 'public deployment changed during crawl'
    atomic_json(output, {'version': 1, 'objects': objects, 'scannedRevision': revision})

if __name__ == '__main__':
    main()
