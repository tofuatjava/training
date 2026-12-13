"""Translate HTTP requests into calls of the UploadApp, and its results into responses."""

import os
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import quote, unquote

from multipart import is_multipart_form, parse_uploaded_files
from storage import InvalidFileName
from uploads import UploadApp, log

STATIC_DIR = Path(__file__).parent / 'static'
CRASH_EXIT_CODE = 1


class UploadRequestHandler(BaseHTTPRequestHandler):
    server_version = 'UploadServer/1.0'

    @property
    def app(self) -> UploadApp:
        return self.server.app

    # ---- routing -------------------------------------------------------------

    def do_GET(self):
        if self.path == '/':
            self.send_html(self.app.index_page())
        elif self.path == '/static/style.css':
            self.send_static('style.css', 'text/css; charset=utf-8')
        elif self.path.startswith('/files/'):
            self.handle_download(self.file_name_after('/files/'))
        elif self.path == '/healthz':
            self.send_text(HTTPStatus.OK, 'ok\n')
        else:
            self.send_text(HTTPStatus.NOT_FOUND, 'not found\n')

    def do_POST(self):
        if self.path == '/upload':
            self.handle_upload()
        elif self.path.startswith('/delete/'):
            self.handle_delete(self.file_name_after('/delete/'))
        elif self.path == '/crash':
            self.handle_crash()
        else:
            self.send_text(HTTPStatus.NOT_FOUND, 'not found\n')

    # ---- actions -------------------------------------------------------------

    def handle_upload(self):
        length = int(self.headers.get('Content-Length') or 0)
        content_type = self.headers.get('Content-Type', '')
        if length > self.app.config.max_upload_bytes:
            self.close_connection = True  # the body is not read
            self.send_text(HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
                           f'file is larger than {self.app.config.max_upload_mb} MB\n')
            return
        if not is_multipart_form(content_type):
            self.send_text(HTTPStatus.BAD_REQUEST, 'expected multipart/form-data\n')
            return

        uploaded_files = parse_uploaded_files(content_type, self.rfile.read(length))
        try:
            saved_names = [self.app.save(file) for file in uploaded_files]
        except InvalidFileName:
            self.send_text(HTTPStatus.BAD_REQUEST, 'invalid file name\n')
            return
        except OSError as error:
            self.send_write_error(error)
            return

        if not saved_names:
            self.send_text(HTTPStatus.BAD_REQUEST, 'no file in request\n')
        elif self.wants_html():
            self.redirect_to_index()
        else:
            self.send_text(HTTPStatus.CREATED, ''.join(f'saved {name}\n' for name in saved_names))

    def handle_download(self, file_name: str):
        try:
            download = self.app.download(file_name)
        except (InvalidFileName, FileNotFoundError, IsADirectoryError):
            self.send_text(HTTPStatus.NOT_FOUND, 'file not found\n')
            return
        disposition = 'inline' if download.show_inline else 'attachment'
        self.send_response(HTTPStatus.OK)
        self.send_header('Content-Type', download.content_type)
        self.send_header('Content-Length', str(len(download.content)))
        self.send_header('Content-Disposition', f"{disposition}; filename*=UTF-8''{quote(download.file_name)}")
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        self.wfile.write(download.content)

    def handle_delete(self, file_name: str):
        try:
            self.app.delete(file_name)
        except (InvalidFileName, FileNotFoundError):
            pass  # nothing to delete: show the list anyway
        self.redirect_to_index()

    def handle_crash(self):
        self.send_text(HTTPStatus.OK, 'Stopping the server process. Reload the page in a few seconds.\n')
        self.wfile.flush()
        log('Stopped through /crash')
        os._exit(CRASH_EXIT_CODE)  # exit at once, like a crash, without cleanup

    # ---- request helpers -----------------------------------------------------

    def file_name_after(self, prefix: str) -> str:
        return unquote(self.path[len(prefix):])

    def wants_html(self) -> bool:
        """Browsers ask for HTML. curl does not, and gets a short text answer instead."""
        return 'text/html' in self.headers.get('Accept', '')

    # ---- response helpers ----------------------------------------------------

    def send_write_error(self, error: OSError):
        # typical cause: the volume belongs to root (see fsGroup in the README)
        user = f'uid {os.getuid()}, gid {os.getgid()}'
        log(f'Cannot write to {self.app.storage.directory}: {error} ({user})')
        self.send_text(HTTPStatus.INTERNAL_SERVER_ERROR,
                       f'cannot write to {self.app.storage.directory}: {error.strerror} (running as {user})\n')

    def redirect_to_index(self):
        self.send_response(HTTPStatus.SEE_OTHER)
        self.send_header('Location', '/')
        self.send_header('Content-Length', '0')
        self.end_headers()

    def send_static(self, file_name: str, content_type: str):
        self.send_body(HTTPStatus.OK, (STATIC_DIR / file_name).read_bytes(), content_type)

    def send_html(self, page: str):
        self.send_body(HTTPStatus.OK, page.encode('utf-8'), 'text/html; charset=utf-8')

    def send_text(self, status: HTTPStatus, text: str):
        self.send_body(status, text.encode('utf-8'), 'text/plain; charset=utf-8')

    def send_body(self, status: HTTPStatus, body: bytes, content_type: str):
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
