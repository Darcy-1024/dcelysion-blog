#!/usr/bin/env python3
"""List only the four approved PUBLIC buckets using existing server credentials.

Credentials remain in memory on the protected server. No private bucket reads.
This explicit scheduled task does not touch the admin publishing/MDX pipeline.
"""
import datetime
import hashlib
import hmac
import json
import os
import pathlib
import subprocess
import tempfile
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

DESTINATIONS = {
    'dcelysion-admin-public': ('article', 'admin-media.dcelysion.cn'),
    'dcelysion-gallery': ('gallery', 'gallery.dcelysion.cn'),
    'dcelysion-wallpapers': ('wallpaper', 'wallpapers.dcelysion.cn'),
    'dcelysion-music': ('music', 'music.dcelysion.cn'),
}

def credentials():
    container = json.loads(subprocess.check_output(['docker', 'inspect', 'dc-admin-formal']))[0]
    env = dict(v.split('=', 1) for v in container['Config']['Env'])
    return env['ADMIN_R2_ENDPOINT'], env['ADMIN_R2_ACCESS_KEY_ID'], env['ADMIN_R2_SECRET_ACCESS_KEY']

def signed_request(endpoint, access, secret, method, bucket, key='', query=None, data=None, mime=None, cache_control='public, max-age=31536000, immutable'):
    base = urllib.parse.urlsplit(endpoint)
    assert base.scheme == 'https' and base.hostname.endswith('.r2.cloudflarestorage.com')
    uri = '/' + bucket + '/' + urllib.parse.quote(key, safe='/~')
    qs = urllib.parse.urlencode(sorted((query or {}).items()), quote_via=urllib.parse.quote)
    now = datetime.datetime.now(datetime.timezone.utc)
    amz = now.strftime('%Y%m%dT%H%M%SZ')
    day = now.strftime('%Y%m%d')
    payload = hashlib.sha256(data or b'').hexdigest()
    canonical_headers = f'host:{base.netloc}\nx-amz-content-sha256:{payload}\nx-amz-date:{amz}\n'
    header_names = 'host;x-amz-content-sha256;x-amz-date'
    canonical = '\n'.join([method, uri, qs, canonical_headers, header_names, payload])
    scope = day + '/auto/s3/aws4_request'
    signing = ('AWS4' + secret).encode()
    for value in [day, 'auto', 's3', 'aws4_request']:
        signing = hmac.new(signing, value.encode(), hashlib.sha256).digest()
    signature = hmac.new(signing, ('AWS4-HMAC-SHA256\n' + amz + '\n' + scope + '\n' + hashlib.sha256(canonical.encode()).hexdigest()).encode(), hashlib.sha256).hexdigest()
    headers = {'x-amz-date': amz, 'x-amz-content-sha256': payload,
               'Authorization': f'AWS4-HMAC-SHA256 Credential={access}/{scope}, SignedHeaders={header_names}, Signature={signature}'}
    if mime:
        headers['Content-Type'] = mime
        headers['Cache-Control'] = cache_control
    return urllib.request.urlopen(urllib.request.Request(endpoint.rstrip('/') + uri + ('?' + qs if qs else ''), data=data, method=method, headers=headers), timeout=90)

def public_plan(previous_objects=None):
    endpoint, access, secret = credentials()
    cached = {}
    for obj in (previous_objects or []):
        if obj.get('etag') and obj.get('mime'):
            cached[(obj['purpose'], obj['key'], obj['size'], obj['etag'])] = obj
    objects = []
    excluded = []
    for bucket, (purpose, host) in DESTINATIONS.items():
        token = None
        while True:
            query = {'list-type': '2', 'max-keys': '1000'}
            if token:
                query['continuation-token'] = token
            with signed_request(endpoint, access, secret, 'GET', bucket, query=query) as response:
                doc = ET.fromstring(response.read())
            ns = {'s': 'http://s3.amazonaws.com/doc/2006-03-01/'}
            for item in doc.findall('s:Contents', ns):
                key = item.findtext('s:Key', namespaces=ns)
                size = int(item.findtext('s:Size', namespaces=ns))
                if key.startswith(('admin-runtime-it/', 'stage3-validation/', 'tracks/seektable-v1/')):
                    excluded.append({'bucket': bucket, 'key': key, 'reason': 'synthetic-or-staging'})
                    continue
                etag = item.findtext('s:ETag', namespaces=ns).strip('"')
                prior = cached.get((purpose, key, size, etag))
                if prior:
                    mime = prior['mime']
                    sha = prior.get('sha256')
                else:
                    with signed_request(endpoint, access, secret, 'HEAD', bucket, key) as head:
                        mime = head.headers.get_content_type()
                        sha = head.headers.get('x-amz-meta-sha256')
                is_music_motion = (
                    purpose == 'music'
                    and key.startswith('motion/')
                    and key.endswith('.bin')
                    and mime == 'application/octet-stream'
                )
                is_music_ttml = (
                    purpose == 'music'
                    and key.startswith('lyrics/')
                    and key.endswith('.ttml')
                    and mime == 'application/ttml+xml'
                )
                if (
                    not mime.startswith(('image/', 'audio/', 'video/'))
                    and not (purpose == 'music' and key.startswith('lyrics/') and key.endswith('.lrc') and mime == 'text/plain')
                    and not is_music_motion
                    and not is_music_ttml
                ):
                    excluded.append({'bucket': bucket, 'key': key, 'reason': 'non-media'})
                    continue
                obj = {'purpose': purpose, 'key': key, 'size': size, 'mime': mime,
                       'etag': etag,
                       'url': 'https://' + host + '/' + urllib.parse.quote(key, safe='/~'),
                       'localKey': purpose + '/' + key}
                if sha:
                    obj['sha256'] = sha
                objects.append(obj)
            if doc.findtext('s:IsTruncated', namespaces=ns) != 'true':
                break
            token = doc.findtext('s:NextContinuationToken', namespaces=ns)
            assert token, 'missing S3 cursor'
    return {'version': 1, 'objects': objects, 'excluded': excluded}

def cached_objects(output):
    try:
        value = json.loads(output.read_text(encoding='utf-8'))
    except (FileNotFoundError, UnicodeDecodeError, json.JSONDecodeError):
        return []
    if not isinstance(value, dict) or value.get('version') != 1 or not isinstance(value.get('objects'), list):
        return []
    return [obj for obj in value['objects'] if isinstance(obj, dict)
            and all(isinstance(obj.get(key), str) for key in ('purpose', 'key', 'mime', 'etag'))
            and type(obj.get('size')) is int]


def refresh_plan(output):
    value = public_plan(cached_objects(output))
    stream = tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=output.parent,
                                         prefix=f'.{output.name}.', delete=False)
    temporary = pathlib.Path(stream.name)
    try:
        with stream:
            json.dump(value, stream, ensure_ascii=False, indent=2)
            stream.write('\n')
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, output)
    finally:
        temporary.unlink(missing_ok=True)
    print(json.dumps({'objects': len(value['objects']), 'bytes': sum(o['size'] for o in value['objects']), 'excluded': len(value['excluded'])}))


if __name__ == '__main__':
    import sys
    refresh_plan(pathlib.Path(sys.argv[1]))
