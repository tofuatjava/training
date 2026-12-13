#!/usr/bin/python3
"""Entry point: a small file upload server that shows what happens to data written in a container.

Uploaded files are stored in UPLOAD_DIR. The page shows whether that directory
lives in the container's own filesystem (lost when the container is replaced)
or on a mounted volume (kept).
"""

import signal
import sys

from config import Config
from http_server import UploadServer
from pages import PageRenderer
from storage import UploadStorage
from uploads import UploadApp, log


def stop_on_sigterm() -> None:
    # Python running as PID 1 in a container ignores SIGTERM unless it has a
    # handler. Without this, `podman stop` and `kubectl delete pod` wait 10 or
    # 30 seconds and then kill the process.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))


def main() -> None:
    stop_on_sigterm()
    config = Config.from_environment()
    storage = UploadStorage(config.upload_dir)
    storage.create_directory()
    app = UploadApp(config, storage, PageRenderer())

    log(f'Starting upload server: PORT={config.port} UPLOAD_DIR={config.upload_dir} '
        f'storage: {storage.location().description}')
    UploadServer(config.port, app).serve_forever()


if __name__ == '__main__':
    main()
