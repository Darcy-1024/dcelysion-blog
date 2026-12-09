#!/usr/bin/env python3
"""Conservative whole-interface observation; never a provider billing ledger.

Enforces only the monthly stop-line (mediaStopAtBytes). Automatically rolls over
to the next monthly cycle when cycleEndsAt passes, and preserves cumulative usage
across reboots or counter rollbacks without locking media admission closed.
"""
import calendar
import datetime
import fcntl
import json
import os
import pathlib
import time

ROOT = pathlib.Path('/opt/dcelysion-media-stage3')
STATE = ROOT / 'operator/host-usage.json'
PERMIT = ROOT / 'admission/permit.json'


def atomic(path, value, mode):
    temp = path.with_suffix('.tmp')
    with open(temp, 'w', encoding='utf-8') as stream:
        os.chmod(temp, mode)
        json.dump(value, stream, separators=(',', ':'))
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temp, path)


def next_cycle_end(cycle_end, now):
    dt = datetime.datetime.fromtimestamp(cycle_end, tz=datetime.timezone.utc)
    while dt.timestamp() <= now:
        year = dt.year + (1 if dt.month == 12 else 0)
        month = 1 if dt.month == 12 else dt.month + 1
        day = min(dt.day, calendar.monthrange(year, month)[1])
        dt = dt.replace(year=year, month=month, day=day)
    return dt.timestamp()


def observe(state, boot, rx, tx, now):
    if state.get('fault'):
        return state, False
    if now >= state['cycleEndsAt']:
        state['cycleEndsAt'] = next_cycle_end(state['cycleEndsAt'], now)
        state['observedBytes'] = 0
        state['bootId'] = boot
        state['lastRx'] = rx
        state['lastTx'] = tx
        state['checkedAt'] = now
        return state, state['observedBytes'] < state['mediaStopAtBytes']
    if state['bootId'] != boot or rx < state['lastRx'] or tx < state['lastTx']:
        state['observedBytes'] += rx + tx
        state.update(bootId=boot, lastRx=rx, lastTx=tx, checkedAt=now)
        return state, state['observedBytes'] < state['mediaStopAtBytes']
    state['observedBytes'] += rx - state['lastRx'] + tx - state['lastTx']
    state.update(lastRx=rx, lastTx=tx, checkedAt=now)
    return state, state['observedBytes'] < state['mediaStopAtBytes']


def main():
    with open(ROOT / 'operator/host-usage.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        now = time.time()
        allowed = False
        try:
            state = json.loads(STATE.read_text())
            interface = state['interface']
            if interface != 'eth0':
                raise ValueError('operator must review interface')
            if state['interfaceMac'] != (pathlib.Path('/sys/class/net') / interface / 'address').read_text().strip():
                state['fault'] = 'interface-review-required'
            counters = pathlib.Path('/sys/class/net') / interface / 'statistics'
            state, allowed = observe(
                state, pathlib.Path('/proc/sys/kernel/random/boot_id').read_text().strip(),
                int((counters / 'rx_bytes').read_text()),
                int((counters / 'tx_bytes').read_text()), now)
            atomic(STATE, state, 0o600)
        except (OSError, ValueError, KeyError, TypeError):
            # Preserve an unreadable/corrupt original for review; no new baseline.
            allowed = False
        atomic(PERMIT, {'allowed': allowed, 'expiresAt': int((now + 45) * 1000)}, 0o644)


if __name__ == '__main__':
    main()
