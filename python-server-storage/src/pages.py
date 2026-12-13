"""Turn application data into HTML, using the templates in templates/."""

import html
import mimetypes
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from string import Template
from urllib.parse import quote

from storage import DiskUsage, StorageLocation, StoredFile

TEMPLATE_DIR = Path(__file__).parent / 'templates'


@dataclass(frozen=True)
class IndexView:
    """Everything the start page shows."""
    files: list[StoredFile]
    location: StorageLocation
    usage: DiskUsage
    hostname: str
    started: datetime
    upload_dir: str
    max_upload_mb: int


def download_url(file_name: str) -> str:
    return '/files/' + quote(file_name)


def delete_url(file_name: str) -> str:
    return '/delete/' + quote(file_name)


def human_size(size: float) -> str:
    if size < 1024:
        return f'{size:.0f} B'
    for unit in ('KB', 'MB', 'GB'):
        size /= 1024
        if size < 1024 or unit == 'GB':
            return f'{size:.1f} {unit}'


class PageRenderer:
    def __init__(self, template_dir: Path = TEMPLATE_DIR):
        self._index = self._load(template_dir, 'index.html')
        self._file_table = self._load(template_dir, 'file_table.html')
        self._file_row = self._load(template_dir, 'file_row.html')
        self._no_files = self._load(template_dir, 'no_files.html')

    def index(self, view: IndexView) -> str:
        return self._index.substitute(
            storage_class='volume' if view.location.is_volume else 'ephemeral',
            storage_title=self._storage_title(view.location),
            storage_text=html.escape(view.location.description),
            hostname=html.escape(view.hostname),
            started=f'{view.started:%Y-%m-%d %H:%M:%S %Z}',
            upload_dir=html.escape(view.upload_dir),
            free=human_size(view.usage.free),
            total=human_size(view.usage.total),
            max_upload_mb=view.max_upload_mb,
            file_count=len(view.files),
            file_list=self._file_list(view.files),
        )

    @staticmethod
    def _storage_title(location: StorageLocation) -> str:
        if location.is_volume:
            return 'Persistent: files are stored on a mounted volume'
        return 'Ephemeral: files are stored inside the container'

    def _file_list(self, files: list[StoredFile]) -> str:
        if not files:
            return self._no_files.substitute()
        rows = ''.join(self._file_row_html(file) for file in files)
        return self._file_table.substitute(rows=rows)

    def _file_row_html(self, file: StoredFile) -> str:
        return self._file_row.substitute(
            thumbnail=self._thumbnail(file.name),
            download_url=download_url(file.name),
            delete_url=delete_url(file.name),
            name=html.escape(file.name),
            size=human_size(file.size),
            uploaded=f'{file.modified:%Y-%m-%d %H:%M:%S}',
        )

    @staticmethod
    def _thumbnail(file_name: str) -> str:
        content_type = mimetypes.guess_type(file_name)[0] or ''
        if not content_type.startswith('image/'):
            return ''
        return f'<img class="thumb" src="{download_url(file_name)}" alt="">'

    @staticmethod
    def _load(template_dir: Path, name: str) -> Template:
        return Template((template_dir / name).read_text(encoding='utf-8'))
