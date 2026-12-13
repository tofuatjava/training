"""The upload directory: the files in it and where it is stored."""

import os
import shutil
from dataclasses import dataclass
from datetime import datetime

from mounts import find_mount


class InvalidFileName(ValueError):
    pass


@dataclass(frozen=True)
class StoredFile:
    name: str
    size: int
    modified: datetime


@dataclass(frozen=True)
class StorageLocation:
    is_volume: bool
    description: str


@dataclass(frozen=True)
class DiskUsage:
    total: int
    free: int


def safe_file_name(name: str | None) -> str:
    """Strip any path from a file name, so nobody can write outside the upload directory."""
    base_name = os.path.basename((name or '').replace('\\', '/')).strip()
    if not base_name or base_name.startswith('.'):
        raise InvalidFileName(name)
    return base_name


class UploadStorage:
    def __init__(self, directory: str):
        self.directory = directory

    def create_directory(self) -> None:
        os.makedirs(self.directory, exist_ok=True)

    def list_files(self) -> list[StoredFile]:
        files = [self._stored_file(entry) for entry in os.scandir(self.directory)
                 if entry.is_file() and not entry.name.startswith('.')]
        return sorted(files, key=lambda file: file.modified, reverse=True)

    def save(self, name: str, content: bytes) -> str:
        file_name = safe_file_name(name)
        with open(self._path(file_name), 'wb') as file:
            file.write(content)
        return file_name

    def read(self, name: str) -> bytes:
        with open(self._path(safe_file_name(name)), 'rb') as file:
            return file.read()

    def delete(self, name: str) -> None:
        os.remove(self._path(safe_file_name(name)))

    def disk_usage(self) -> DiskUsage:
        usage = shutil.disk_usage(self.directory)
        return DiskUsage(total=usage.total, free=usage.free)

    def location(self) -> StorageLocation:
        mount = find_mount(self.directory)
        if mount is None:
            return StorageLocation(is_volume=False, description='unknown')
        if mount.is_root:
            return StorageLocation(is_volume=False, description=f'container filesystem ({mount.fstype})')
        return StorageLocation(
            is_volume=True,
            description=f'volume mounted at {mount.mount_point} ({mount.fstype}, source: {mount.source})')

    def _path(self, file_name: str) -> str:
        return os.path.join(self.directory, file_name)

    @staticmethod
    def _stored_file(entry: os.DirEntry) -> StoredFile:
        stat = entry.stat()
        return StoredFile(entry.name, stat.st_size, datetime.fromtimestamp(stat.st_mtime).astimezone())
