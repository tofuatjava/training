#!/usr/bin/python3

import http.server
import os
import socket
import socketserver
from http import HTTPStatus

# Configuration comes from the environment, with defaults for local runs.
# Nothing is hard-coded: the same image behaves differently depending on
# the variables you pass to `podman run -e ...` or set in Kubernetes.
GREETING = os.environ.get('GREETING', 'Hello world')
PORT = int(os.environ.get('PORT', '8000'))
APP_ENV = os.environ.get('APP_ENV', 'development')


class Handler(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        body = f'{GREETING} (environment: {APP_ENV}, host: {socket.gethostname()})\n'
        self.send_response(HTTPStatus.OK)
        self.send_header('Content-Type', 'text/plain; charset=utf-8')
        self.end_headers()
        self.wfile.write(body.encode('utf-8'))


class DualStackServer(socketserver.TCPServer):
    # listen on IPv6 and IPv4 (::), otherwise IPv6 connections forwarded
    # by rootless podman (pasta) to the container get reset
    address_family = socket.AF_INET6

    def server_bind(self):
        self.socket.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
        super().server_bind()


print(f'Starting server: PORT={PORT} APP_ENV={APP_ENV} GREETING={GREETING!r}', flush=True)
httpd = DualStackServer(('::', PORT), Handler)
httpd.serve_forever()
