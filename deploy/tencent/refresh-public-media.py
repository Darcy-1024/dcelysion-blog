#!/usr/bin/env python3
"""Single scheduled writer for the public eligibility pipeline; no budget writes."""
import pathlib
import subprocess
import sys

BASE = pathlib.Path('/opt/dcelysion-media-stage3/operator/all-public-20261012')
BIN = pathlib.Path('/opt/dcelysion-media-stage3/operator/public-sync')
COS_ENV = pathlib.Path('/etc/dcelysion/cos-sync.env')

def run(script, *args):
    subprocess.run([sys.executable, str(BIN / script), *map(str, args)], check=True)


def main():
    import fcntl
    BASE.mkdir(mode=0o700, exist_ok=True)
    with (BASE / 'refresh.lock').open('w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        # The old disk-backed service and its public root have been retired.
        index = BASE / 'distribution-index.json'
        if not COS_ENV.is_file() or not index.is_file():
            raise RuntimeError('COS configuration or approved distribution index missing')
        shared = ('--cos-env', COS_ENV, '--index', index, '--receipts', BASE / 'receipts.json',
                  '--registered-music')
        run('public_r2_plan.py', BASE / 'scheduled-plan.json')
        run('sync_public_media.py', BASE / 'scheduled-plan.json', *shared,
            '--bytes-per-second', '10485760', '--s3-source')
        run('sync-published-site-media.py', '--cos-env', COS_ENV, BASE / 'local-plan.json')
        run('register-public-media.py', *shared, '--local-plan', BASE / 'local-plan.json',
            '--report', BASE / 'scheduled-registration.json', '--manifest-out', BASE / 'public-manifest.json')


if __name__ == '__main__':
    main()
