#!/usr/bin/env python3
"""Minimal Tencent Cloud COS XML API client using Python stdlib only.

Supports COS V5 signing (q-sign-algorithm=sha1), streaming file PUT, HEAD, and
Range GET over the Shanghai internal endpoint with zero third-party packages.
"""
import hashlib
import hmac
import http.client
import os
import pathlib
import ssl
import time
import urllib.parse


def matches_head(head, *, size, mime, sha256):
    """Check object metadata, allowing legacy uploads without SHA-256 metadata."""
    return bool(head and head['size'] == size and head['mime'] == mime
                and head.get('sha256') in (None, sha256))


def load_env(path):
    config = {}
    for raw in pathlib.Path(path).read_text(encoding='utf-8').splitlines():
        line = raw.strip()
        if not line or line.startswith('#'):
            continue
        key, value = line.split('=', 1)
        config[key.strip()] = value.strip().strip('"').strip("'")
    return config


def cos_v5_authorization(secret_id, secret_key, method, pathname, headers, params=None, now=None, expire_seconds=3600):
    """Build Tencent Cloud COS V5 Authorization header."""
    ts = int(time.time() if now is None else now)
    key_time = f'{ts - 60};{ts + expire_seconds}'
    sign_key = hmac.new(secret_key.encode('utf-8'), key_time.encode('utf-8'), hashlib.sha1).hexdigest()

    norm_params = {}
    for k, v in (params or {}).items():
        norm_params[urllib.parse.quote(str(k).lower(), safe='')] = urllib.parse.quote(str(v), safe='')
    param_keys = sorted(norm_params.keys())
    url_param_list = ';'.join(param_keys)
    http_params = '&'.join(f'{k}={norm_params[k]}' for k in param_keys)

    norm_headers = {}
    for k, v in headers.items():
        lk = str(k).lower()
        if lk in ('host', 'content-type', 'content-length', 'content-md5', 'cache-control', 'range') or lk.startswith('x-cos-'):
            norm_headers[urllib.parse.quote(lk, safe='')] = urllib.parse.quote(str(v).strip(), safe='')
    header_keys = sorted(norm_headers.keys())
    header_list = ';'.join(header_keys)
    http_headers = '&'.join(f'{k}={norm_headers[k]}' for k in header_keys)

    http_string = f'{method.lower()}\n{pathname}\n{http_params}\n{http_headers}\n'
    sha1_http = hashlib.sha1(http_string.encode('utf-8')).hexdigest()
    string_to_sign = f'sha1\n{key_time}\n{sha1_http}\n'
    signature = hmac.new(sign_key.encode('utf-8'), string_to_sign.encode('utf-8'), hashlib.sha1).hexdigest()
    return (
        f'q-sign-algorithm=sha1&q-ak={secret_id}&q-sign-time={key_time}'
        f'&q-key-time={key_time}&q-header-list={header_list}'
        f'&q-url-param-list={url_param_list}&q-signature={signature}'
    )


class CosClient:
    def __init__(self, endpoint, secret_id, secret_key, key_prefix='media/objects/', timeout=300):
        parsed = urllib.parse.urlsplit(endpoint.rstrip('/'))
        if parsed.scheme not in ('https', 'http') or not parsed.netloc:
            raise ValueError('invalid COS endpoint')
        self.scheme = parsed.scheme
        self.host = parsed.netloc
        self.secret_id = secret_id
        self.secret_key = secret_key
        self.key_prefix = key_prefix.strip('/') + '/' if key_prefix.strip('/') else ''
        self.timeout = timeout
        self._ssl_ctx = ssl.create_default_context() if self.scheme == 'https' else None

    @classmethod
    def from_env_file(cls, env_path):
        env = load_env(env_path)
        return cls(
            endpoint=env['COS_ENDPOINT'],
            secret_id=env['COS_SECRET_ID'],
            secret_key=env['COS_SECRET_KEY'],
            key_prefix=env.get('COS_KEY_PREFIX', 'media/objects/'),
        )

    def _full_paths(self, local_key):
        clean = local_key.lstrip('/')
        raw_path = '/' + self.key_prefix + clean
        encoded_path = '/' + urllib.parse.quote(self.key_prefix + clean, safe='/')
        return raw_path, encoded_path

    def _connect(self):
        if self.scheme == 'https':
            return http.client.HTTPSConnection(self.host, timeout=self.timeout, context=self._ssl_ctx)
        return http.client.HTTPConnection(self.host, timeout=self.timeout)

    def head_object(self, local_key):
        raw_path, encoded_path = self._full_paths(local_key)
        headers = {'Host': self.host}
        headers['Authorization'] = cos_v5_authorization(self.secret_id, self.secret_key, 'HEAD', raw_path, headers)
        conn = self._connect()
        try:
            conn.request('HEAD', encoded_path, headers=headers)
            resp = conn.getresponse()
            resp.read()
            if resp.status == 404:
                return None
            if resp.status != 200:
                raise RuntimeError(f'COS HEAD {encoded_path} failed: HTTP {resp.status}')
            ctype = resp.getheader('Content-Type') or ''
            mime = ctype.split(';', 1)[0].strip().lower()
            return {
                'size': int(resp.getheader('Content-Length') or 0),
                'mime': mime,
                'etag': (resp.getheader('ETag') or '').strip('"'),
                'sha256': resp.getheader('x-cos-meta-sha256'),
            }
        finally:
            conn.close()

    def put_file(self, local_key, file_path, size, mime, sha256,
                 cache_control='public, max-age=31536000, immutable'):
        raw_path, encoded_path = self._full_paths(local_key)
        headers = {
            'Host': self.host,
            'Content-Type': mime,
            'Content-Length': str(size),
            'Cache-Control': cache_control,
            'x-cos-meta-sha256': sha256,
        }
        headers['Authorization'] = cos_v5_authorization(self.secret_id, self.secret_key, 'PUT', raw_path, headers)
        conn = self._connect()
        try:
            conn.putrequest('PUT', encoded_path, skip_host=True)
            for k, v in headers.items():
                conn.putheader(k, v)
            conn.endheaders()
            sent = 0
            with pathlib.Path(file_path).open('rb') as stream:
                for chunk in iter(lambda: stream.read(65536), b''):
                    conn.send(chunk)
                    sent += len(chunk)
            if sent != size:
                raise RuntimeError(f'COS PUT size mismatch: sent {sent}, expected {size}')
            resp = conn.getresponse()
            body = resp.read()
            if resp.status != 200:
                snippet = body[:300].decode('utf-8', errors='replace')
                raise RuntimeError(f'COS PUT {encoded_path} failed: HTTP {resp.status} {snippet}')
            return (resp.getheader('ETag') or '').strip('"')
        finally:
            conn.close()

    def put_bytes(self, local_key, data, mime, sha256,
                  cache_control='public, max-age=31536000, immutable'):
        raw_path, encoded_path = self._full_paths(local_key)
        headers = {
            'Host': self.host,
            'Content-Type': mime,
            'Content-Length': str(len(data)),
            'Cache-Control': cache_control,
            'x-cos-meta-sha256': sha256,
        }
        headers['Authorization'] = cos_v5_authorization(self.secret_id, self.secret_key, 'PUT', raw_path, headers)
        conn = self._connect()
        try:
            conn.request('PUT', encoded_path, body=data, headers=headers)
            resp = conn.getresponse()
            body = resp.read()
            if resp.status != 200:
                snippet = body[:300].decode('utf-8', errors='replace')
                raise RuntimeError(f'COS PUT {encoded_path} failed: HTTP {resp.status} {snippet}')
            return (resp.getheader('ETag') or '').strip('"')
        finally:
            conn.close()

    def get_range(self, local_key, start, end):
        raw_path, encoded_path = self._full_paths(local_key)
        headers = {'Host': self.host, 'Range': f'bytes={start}-{end}'}
        headers['Authorization'] = cos_v5_authorization(self.secret_id, self.secret_key, 'GET', raw_path, headers)
        conn = self._connect()
        try:
            conn.request('GET', encoded_path, headers=headers)
            resp = conn.getresponse()
            body = resp.read()
            if resp.status != 206:
                raise RuntimeError(f'COS Range GET {encoded_path} failed: HTTP {resp.status}')
            return body
        finally:
            conn.close()
