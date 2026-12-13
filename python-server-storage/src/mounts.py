"""Find out which mount a path belongs to, from /proc/self/mountinfo (Linux only)."""

import os
from dataclasses import dataclass

MOUNTINFO = '/proc/self/mountinfo'


@dataclass(frozen=True)
class Mount:
    mount_point: str
    fstype: str
    source: str

    @property
    def is_root(self) -> bool:
        return self.mount_point == '/'


def find_mount(path: str) -> Mount | None:
    """Return the mount that contains path: the one with the longest matching mount point."""
    target = os.path.realpath(path)
    containing = [mount for mount in _read_mounts() if _contains(mount.mount_point, target)]
    return max(containing, key=lambda mount: len(mount.mount_point), default=None)


def _read_mounts() -> list[Mount]:
    try:
        with open(MOUNTINFO) as mountinfo:
            return [_parse_line(line) for line in mountinfo]
    except OSError:
        return []  # not Linux: no mount information


def _parse_line(line: str) -> Mount:
    # Format: id parent major:minor root MOUNT_POINT options ... - FSTYPE SOURCE options
    mount_fields, _, filesystem_fields = line.partition(' - ')
    mount_point = mount_fields.split()[4].replace('\\040', ' ')
    fstype, source = filesystem_fields.split()[:2]
    return Mount(mount_point, fstype, source)


def _contains(mount_point: str, path: str) -> bool:
    return path == mount_point or path.startswith(mount_point.rstrip('/') + '/')
