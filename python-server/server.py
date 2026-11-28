#!/usr/bin/python3

import http.server
import socket
import socketserver
from http import HTTPStatus


class Handler(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        self.send_response(HTTPStatus.OK)
        self.end_headers()
        self.wfile.write(b'Hello world')


class DualStackServer(socketserver.TCPServer):
    # listen on IPv6 and IPv4 (::), otherwise IPv6 connections forwarded
    # by rootless podman (pasta) to the container get reset
    address_family = socket.AF_INET6

    def server_bind(self):
        self.socket.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
        super().server_bind()


httpd = DualStackServer(('::', 8000), Handler)
httpd.serve_forever()