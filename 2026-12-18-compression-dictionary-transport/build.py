from hashlib import sha256
from os.path import commonprefix
from pathlib import Path

from brotli_codec import compress, decompress
from samples import index_page, sample_pages


DIST = Path(__file__).resolve().parent / "dist"
DCB_MAGIC = b"\xffDCB"


def extract_dictionary(pages):
    # Keep the shared beginning and ending, so entry-specific text stays out of the dictionary.
    prefix = commonprefix(pages)
    suffix = commonprefix([page[len(prefix):][::-1] for page in pages])[::-1]
    return prefix + suffix


def print_sizes(dist=DIST):
    rows = []
    for page in sorted((dist / "entries").glob("*.html")):
        sizes = tuple(Path(f"{page}{extension}").stat().st_size for extension in ("", ".br", ".dcb"))
        rows.append((f"/entries/{page.name}", *sizes))
    print(f"{'Page':<24} {'HTML (B)':>9} {'.br (B)':>9} {'.dcb (B)':>9}")
    totals = (sum(row[column] for row in rows) for column in range(1, 4))
    for name, original, plain, shared in [*rows, ("Total", *totals)]:
        print(f"{name:<24} {original:>9} {plain:>9} {shared:>9}")
    print(f"Dictionary: {(dist / 'dictionary.dict').stat().st_size} B (.dcb includes 36 B per page)")


def build():
    pages = sample_pages()
    dictionary = extract_dictionary(list(pages.values()))
    header = DCB_MAGIC + sha256(dictionary).digest()
    entries = DIST / "entries"
    entries.mkdir(parents=True, exist_ok=True)
    (DIST / "dictionary.dict").write_bytes(dictionary)
    (DIST / "index.html").write_bytes(index_page())
    for name, original in pages.items():
        plain = compress(original)
        shared = compress(original, dictionary)
        if decompress(plain, len(original)) != original:
            raise ValueError(f"plain Brotli round-trip failed for {name}")
        if decompress(shared, len(original), dictionary) != original:
            raise ValueError(f"shared Brotli round-trip failed for {name}")
        (entries / name).write_bytes(original)
        (entries / f"{name}.br").write_bytes(plain)
        (entries / f"{name}.dcb").write_bytes(header + shared)


if __name__ == "__main__":
    build()
    print_sizes()
