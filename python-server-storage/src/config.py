"""Configuration of the upload server, read once from environment variables."""

import os
from dataclasses import dataclass

BYTES_PER_MB = 1024 * 1024


@dataclass(frozen=True)
class Config:
    upload_dir: str
    port: int
    max_upload_mb: int

    @property
    def max_upload_bytes(self) -> int:
        return self.max_upload_mb * BYTES_PER_MB

    @classmethod
    def from_environment(cls) -> 'Config':
        return cls(
            upload_dir=os.environ.get('UPLOAD_DIR', '/data'),
            port=int(os.environ.get('PORT', '8000')),
            max_upload_mb=int(os.environ.get('MAX_UPLOAD_MB', '10')),
        )
