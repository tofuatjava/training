"""Read the files out of a multipart/form-data request body.

The standard library has no form parser any more (the cgi module was removed
in Python 3.13), but a multipart/form-data body is a MIME message, so the
email package can parse it.
"""

from dataclasses import dataclass
from email.parser import BytesParser
from email.policy import HTTP


@dataclass(frozen=True)
class UploadedFile:
    file_name: str
    content: bytes


def is_multipart_form(content_type: str) -> bool:
    return content_type.startswith('multipart/form-data')


def parse_uploaded_files(content_type: str, body: bytes) -> list[UploadedFile]:
    header = b'Content-Type: ' + content_type.encode('latin-1') + b'\r\n\r\n'
    message = BytesParser(policy=HTTP).parsebytes(header + body)
    return [UploadedFile(part.get_filename(), part.get_payload(decode=True) or b'')
            for part in message.iter_parts()
            if part.get_filename()]
