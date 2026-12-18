"""CDT framing around the parent trial's Brotli codec."""

from hashlib import sha256
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from brotli_codec import QUALITY, compress, decompress  # noqa: E402


MAGIC = b"\xffDCB"
HEADER_SIZE = len(MAGIC) + sha256().digest_size


def encode_dcb(data, dictionary):
    return MAGIC + sha256(dictionary).digest() + compress(data, dictionary)


def decode_dcb(data, size, dictionary):
    if data[:HEADER_SIZE] != MAGIC + sha256(dictionary).digest():
        raise ValueError("Unexpected DCB magic or dictionary hash")
    return decompress(data[HEADER_SIZE:], size, dictionary)
