"""The upload application itself, independent of HTTP."""

import mimetypes
import socket
from dataclasses import dataclass
from datetime import datetime

from config import Config
from multipart import UploadedFile
from pages import IndexView, PageRenderer
from storage import UploadStorage

# File types the browser may show directly. Everything else is downloaded,
# so an uploaded HTML file can't run scripts on this page.
INLINE_TYPES = ('image/png', 'image/jpeg', 'image/gif', 'image/webp', 'text/plain', 'application/pdf')


@dataclass(frozen=True)
class Download:
    file_name: str
    content: bytes
    content_type: str
    show_inline: bool


class UploadApp:
    def __init__(self, config: Config, storage: UploadStorage, pages: PageRenderer):
        self.config = config
        self.storage = storage
        self.pages = pages
        self.hostname = socket.gethostname()
        self.started = datetime.now().astimezone()

    def index_page(self) -> str:
        return self.pages.index(IndexView(
            files=self.storage.list_files(),
            location=self.storage.location(),
            usage=self.storage.disk_usage(),
            hostname=self.hostname,
            started=self.started,
            upload_dir=self.storage.directory,
            max_upload_mb=self.config.max_upload_mb,
        ))

    def save(self, uploaded_file: UploadedFile) -> str:
        saved_name = self.storage.save(uploaded_file.file_name, uploaded_file.content)
        log(f'Saved {saved_name} ({len(uploaded_file.content)} bytes) to {self.storage.directory}')
        return saved_name

    def download(self, file_name: str) -> Download:
        content = self.storage.read(file_name)
        content_type = mimetypes.guess_type(file_name)[0] or 'application/octet-stream'
        return Download(file_name, content, content_type, show_inline=content_type in INLINE_TYPES)

    def delete(self, file_name: str) -> None:
        self.storage.delete(file_name)
        log(f'Deleted {file_name}')


def log(message: str) -> None:
    print(message, flush=True)
