"""The HTTP server: listens on IPv4 and IPv6 and hands every request to the UploadApp."""

import socket
from http.server import ThreadingHTTPServer

from http_handler import UploadRequestHandler
from uploads import UploadApp


class DualStackServer(ThreadingHTTPServer):
    # listen on IPv6 and IPv4 (::), otherwise IPv6 connections forwarded
    # by rootless podman (pasta) to the container get reset
    address_family = socket.AF_INET6

    def server_bind(self):
        self.socket.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
        super().server_bind()


class UploadServer(DualStackServer):
    """Gives each request handler access to the application (self.server.app)."""

    def __init__(self, port: int, app: UploadApp):
        self.app = app
        super().__init__(('::', port), UploadRequestHandler)
