#!/usr/bin/env python3
"""Single scheduled writer for the public eligibility pipeline; no budget writes."""
import pathlib
import subprocess
import sys

BASE = pathlib.Path('/opt/dcelysion-media-stage3/operator/all-public-20261012')
BIN = pathlib.Path('/opt/dcelysion-media-stage3/operator/public-sync')
ROOT = '/opt/dcelysion-media-stage3/public'
COS_ENV = pathlib.Path('/etc/dcelysion/cos-sync.env')
INDEX = BASE / 'distribution-index.json'

def run(script, *args):
    subprocess.run([sys.executable, str(BIN / script), *map(str, args)], check=True)


def main():
    import fcntl
    BASE.mkdir(mode=0o700, exist_ok=True)
    with (BASE / 'refresh.lock').open('w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        run('public_r2_plan.py', BASE / 'scheduled-plan.json')
        if COS_ENV.is_file():
            run('sync_public_media.py', BASE / 'scheduled-plan.json', '--cos-env', COS_ENV,
                '--index', INDEX, '--receipts', BASE / 'receipts.json',
                '--bytes-per-second', '10485760', '--s3-source')
            run('sync-published-site-media.py', '--cos-env', COS_ENV, BASE / 'local-plan.json')
            run('register-public-media.py', '--cos-env', COS_ENV, '--index', INDEX,
                '--receipts', BASE / 'receipts.json', '--local-plan', BASE / 'local-plan.json',
                '--report', BASE / 'scheduled-registration.json', '--manifest-out', BASE / 'public-manifest.json')
        else:
            run('sync_public_media.py', BASE / 'scheduled-plan.json', '--root', ROOT,
                '--receipts', BASE / 'receipts.json', '--s3-source', '--registered-music')
            run('sync-published-site-media.py', ROOT, BASE / 'local-plan.json')
            run('register-public-media.py', '--root', ROOT, '--receipts', BASE / 'receipts.json',
                '--local-plan', BASE / 'local-plan.json', '--registered-music',
                '--report', BASE / 'scheduled-registration.json', '--manifest-out', BASE / 'public-manifest.json')


if __name__ == '__main__':
    main()
