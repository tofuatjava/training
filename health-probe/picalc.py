#!/usr/bin/python3
"""Calculates pi to produce CPU load, and reports its health to Kubernetes.

The application can be made unhealthy on purpose, to show what the three
Kubernetes probes do:

  startup    the server warms up for STARTUP_DELAY seconds before it listens
  liveness   POST /admin/hang  blocks the worker, as a deadlock would
  readiness  POST /admin/ready/off, or more than MAX_BUSY calculations at once
"""

import logging
import os
import signal
import socket
import sys
import threading
import time

from flask import Flask, jsonify, request

PORT = int(os.environ.get('PORT', '8080'))
STARTUP_DELAY = float(os.environ.get('STARTUP_DELAY', '10'))
MAX_BUSY = int(os.environ.get('MAX_BUSY', '2'))
HEARTBEAT_TIMEOUT = float(os.environ.get('HEARTBEAT_TIMEOUT', '5'))
DEFAULT_TERMS = 100_000
MAX_TERMS = 50_000_000

HOSTNAME = socket.gethostname()
STARTED_AT = time.strftime('%H:%M:%S')

app = Flask(__name__)
log = logging.getLogger('picalc')


def gregory_leibniz(terms):
    """Approximate pi with the Gregory-Leibniz series: 4/1 - 4/3 + 4/5 - ..."""
    pi = 0.0
    for i in range(terms):
        pi += 4 * (-1) ** i / (2 * i + 1)
    return pi


# --- Application state ------------------------------------------------------

state_lock = threading.Lock()
busy = 0                  # calculations running right now
accepting = True          # switched by /admin/ready/on|off
hung = threading.Event()  # set by /admin/hang, never cleared
last_heartbeat = time.monotonic()


def block_forever():
    """What a deadlocked thread does: wait for something that never happens."""
    threading.Event().wait()


def heartbeat():
    """The worker loop of the application. While it runs, it sends a heartbeat
    every second. When the application hangs, the heartbeat stops."""
    global last_heartbeat
    while True:
        if hung.is_set():
            block_forever()
        last_heartbeat = time.monotonic()
        time.sleep(1)


# --- Health checks ----------------------------------------------------------
# A probe only looks at the HTTP status: 200-399 is success, anything else
# (or no answer within timeoutSeconds) is a failure. The JSON body is for you.

def health_response(ok, checks):
    body = {'status': 'ok' if ok else 'failing', 'host': HOSTNAME, 'checks': checks}
    return jsonify(body), (200 if ok else 503)


@app.get('/health/live')
def live():
    """Liveness: is the process still working, or should it be restarted?
    Checks only things that a restart can fix. Never checks other services."""
    age = time.monotonic() - last_heartbeat
    ok = age < HEARTBEAT_TIMEOUT
    return health_response(ok, {'heartbeat': f'{age:.1f}s ago (limit {HEARTBEAT_TIMEOUT:g}s)'})


@app.get('/health/ready')
def ready():
    """Readiness: should this pod get new requests right now?"""
    with state_lock:
        checks = {
            'accepting': accepting,
            'busy': f'{busy} of {MAX_BUSY} calculations',
        }
        ok = accepting and busy < MAX_BUSY
    return health_response(ok, checks)


# --- The workload -----------------------------------------------------------

@app.get('/')
def pi_calc():
    """Calculate pi. /?n=5000000 makes the calculation (and the load) larger."""
    global busy
    terms = min(int(request.args.get('n', DEFAULT_TERMS)), MAX_TERMS)
    if hung.is_set():
        block_forever()
    with state_lock:
        busy += 1
    try:
        start = time.monotonic()
        pi = gregory_leibniz(terms)
        seconds = time.monotonic() - start
    finally:
        with state_lock:
            busy -= 1
    return (f'Approximate value of pi: {pi} ({terms} terms, {seconds:.2f} s, '
            f'host: {HOSTNAME}, started: {STARTED_AT})\n')


# --- Break it on purpose ----------------------------------------------------

@app.post('/admin/hang')
def admin_hang():
    """Simulate a deadlock: the process keeps running, but does no work."""
    hung.set()
    log.warning('hang requested: the worker stops, requests to / will never finish')
    return f'{HOSTNAME} hangs now\n'


@app.post('/admin/crash')
def admin_crash():
    """Simulate a crash: the process exits with code 1."""
    log.warning('crash requested: exiting with code 1')
    threading.Timer(0.2, os._exit, args=[1]).start()
    return f'{HOSTNAME} exits now\n'


@app.post('/admin/ready/<switch>')
def admin_ready(switch):
    """Take the pod out of the load balancer and back, e.g. for maintenance."""
    global accepting
    if switch not in ('on', 'off'):
        return 'use /admin/ready/on or /admin/ready/off\n', 400
    with state_lock:
        accepting = switch == 'on'
    log.warning('readiness switched %s', switch)
    return f'{HOSTNAME} readiness {switch}\n'


# --- Startup ----------------------------------------------------------------

def warm_up(seconds):
    """A slow start, as when an application loads data or fills a cache.
    The server does not listen yet, so every probe fails until this is done."""
    log.warning('warming up for %g seconds, the server is not listening yet', seconds)
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        gregory_leibniz(100_000)
    log.warning('warm-up done')


def stop(signum, frame):
    """Kubernetes and Podman stop a container with SIGTERM. A process with PID 1
    gets no default handler for it, so without this the container would only
    stop after the grace period (30 s), with SIGKILL."""
    log.warning('SIGTERM received, shutting down')
    sys.exit(0)


if __name__ == '__main__':
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(name)s %(message)s')
    signal.signal(signal.SIGTERM, stop)
    log.warning('config: PORT=%d STARTUP_DELAY=%g MAX_BUSY=%d HEARTBEAT_TIMEOUT=%g',
                PORT, STARTUP_DELAY, MAX_BUSY, HEARTBEAT_TIMEOUT)
    warm_up(STARTUP_DELAY)
    threading.Thread(target=heartbeat, daemon=True).start()
    # '::' listens on IPv6 and IPv4, see step 3. threaded=True serves the
    # probes while a calculation is running.
    app.run(host='::', port=PORT, threaded=True)
