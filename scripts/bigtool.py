#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Read and write Westwood/EA BIGF archives (Generals / Zero Hour .big files).

Why this exists: the asset shrink (docs/ASSET-SIZE.md) needs to re-encode the contents of
retail archives — .wav PCM to MP3, .tga to DDS — which means unpacking and repacking .big
containers. Nothing else in the tree could do that; the previous route was extracting archives
back out of the packed assets.data by manifest offsets, which is no longer necessary.

FORMAT (verified empirically against AudioZH.big, not taken from documentation):

    magic        4 bytes   b"BIGF"
    total_size   uint32    LITTLE endian - equals the file size on disk
    num_entries  uint32    BIG endian
    data_start   uint32    BIG endian - offset of the first file's bytes
    entries[]              per entry, packed back to back:
        offset   uint32    BIG endian
        size     uint32    BIG endian
        name     cstring   NUL-terminated, backslash-separated (e.g. Data\\Audio\\Sounds\\x.wav)

Note the mixed endianness of total_size against everything else. That is genuinely how the
format is written - AudioZH.big's header reads 66 af 6d 01 for a 23,965,542-byte file
(0x016daf66 little-endian). Reading it big-endian yields 1,722,600,193 and looks like a
corrupt archive, which is the trap this comment exists to prevent.

SAFETY: the retail install is read-only source data (user instruction). `pack` refuses to write
anywhere inside a directory that also contains a retail install marker, and refuses to overwrite
an existing file unless --force is given. See guard_output_path().
"""
import argparse
import os
import struct
import sys
from pathlib import Path

MAGIC = b"BIGF"
HEADER = struct.Struct(">II")  # num_entries, data_start (big endian)
ENTRY = struct.Struct(">II")   # offset, size (big endian)

# A directory holding any of these is a retail install, never a build output.
INSTALL_MARKERS = ("Generals.exe", "__Installer", "ZH_Generals")


class BigEntry:
    __slots__ = ("name", "offset", "size")

    def __init__(self, name: str, offset: int, size: int):
        self.name, self.offset, self.size = name, offset, size

    def __repr__(self) -> str:
        return f"BigEntry({self.name!r}, offset={self.offset}, size={self.size})"


def read_index(path: Path) -> list[BigEntry]:
    """Parse an archive's index. Does not read file payloads."""
    with path.open("rb") as fh:
        magic = fh.read(4)
        if magic != MAGIC:
            raise ValueError(f"{path}: not a BIGF archive (magic {magic!r})")
        (total_size,) = struct.unpack("<I", fh.read(4))
        actual = path.stat().st_size
        if total_size != actual:
            # Not fatal - some archives in the wild disagree - but it is worth saying out loud,
            # because the usual cause is reading this field big-endian somewhere.
            print(f"warn: {path.name}: header size {total_size} != file size {actual}",
                  file=sys.stderr)
        num_entries, _data_start = HEADER.unpack(fh.read(8))

        entries = []
        for _ in range(num_entries):
            offset, size = ENTRY.unpack(fh.read(8))
            name = bytearray()
            while (ch := fh.read(1)) not in (b"\0", b""):
                name += ch
            entries.append(BigEntry(name.decode("latin-1"), offset, size))
    return entries


def guard_output_path(out: Path) -> None:
    """Refuse to write into a retail install.

    The retail game data is the only copy on this machine and the user's instruction is explicit
    that it must never be modified. A repacker is exactly the kind of tool that would clobber it
    by a single wrong argument, so the check is here rather than left to the caller.
    """
    out = out.resolve()
    for parent in (out, *out.parents):
        if not parent.is_dir():
            continue
        if any((parent / m).exists() for m in INSTALL_MARKERS):
            raise SystemExit(
                f"refusing to write inside what looks like a retail install: {parent}\n"
                f"  (found one of {INSTALL_MARKERS})\n"
                f"  The retail data is read-only source. Write to a separate work directory."
            )


def cmd_list(args) -> int:
    entries = read_index(Path(args.archive))
    total = 0
    by_ext: dict[str, list[int]] = {}
    for e in entries:
        total += e.size
        ext = os.path.splitext(e.name)[1].lower() or "(none)"
        by_ext.setdefault(ext, []).append(e.size)
        if args.verbose:
            print(f"{e.size:>10}  {e.name}")
    print(f"{len(entries)} entries, {total} bytes ({total / 2**20:.1f} MiB) of payload")
    for ext, sizes in sorted(by_ext.items(), key=lambda kv: -sum(kv[1])):
        print(f"  {ext:<8} {len(sizes):>5} files  {sum(sizes) / 2**20:>9.1f} MiB")
    return 0


def cmd_extract(args) -> int:
    src = Path(args.archive)
    out = Path(args.out)
    guard_output_path(out)
    entries = read_index(src)
    out.mkdir(parents=True, exist_ok=True)
    written = 0
    with src.open("rb") as fh:
        for e in entries:
            # Archive names are Windows-style; map to POSIX under `out`. Reject any name that
            # would escape the output directory - an archive is untrusted input here.
            rel = Path(e.name.replace("\\", "/"))
            if rel.is_absolute() or ".." in rel.parts:
                raise SystemExit(f"refusing unsafe entry name: {e.name!r}")
            dest = out / rel
            dest.parent.mkdir(parents=True, exist_ok=True)
            fh.seek(e.offset)
            data = fh.read(e.size)
            if len(data) != e.size:
                raise SystemExit(f"{src}: truncated reading {e.name} "
                                 f"({len(data)} of {e.size} bytes)")
            dest.write_bytes(data)
            written += 1
    print(f"extracted {written} entries to {out}")
    return 0


def cmd_pack(args) -> int:
    root = Path(args.dir)
    out = Path(args.out)
    guard_output_path(out)
    if out.exists() and not args.force:
        raise SystemExit(f"{out} exists (use --force to overwrite)")
    if not root.is_dir():
        raise SystemExit(f"not a directory: {root}")

    # Deterministic order: sorted by archive name. The retail archives are not sorted, so a
    # repack is never byte-identical to the original even with identical payloads — order is
    # what differs. Determinism matters more here than matching EA's layout, because it makes
    # a repack reproducible and diffable.
    files = sorted(p for p in root.rglob("*") if p.is_file())
    names = [str(p.relative_to(root)).replace("/", "\\") for p in files]

    index_size = sum(ENTRY.size + len(n.encode("latin-1")) + 1 for n in names)
    data_start = 4 + 4 + HEADER.size + index_size

    offsets, cursor = [], data_start
    for p in files:
        offsets.append(cursor)
        cursor += p.stat().st_size
    total_size = cursor

    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("wb") as fh:
        fh.write(MAGIC)
        fh.write(struct.pack("<I", total_size))   # little endian, per the format note above
        fh.write(HEADER.pack(len(files), data_start))
        for name, off, p in zip(names, offsets, files):
            fh.write(ENTRY.pack(off, p.stat().st_size))
            fh.write(name.encode("latin-1") + b"\0")
        assert fh.tell() == data_start, (fh.tell(), data_start)
        for p in files:
            fh.write(p.read_bytes())
        assert fh.tell() == total_size, (fh.tell(), total_size)
    print(f"packed {len(files)} entries -> {out} ({total_size / 2**20:.1f} MiB)")
    return 0


def cmd_verify(args) -> int:
    """Round-trip check: every entry in `archive` must appear in `other` with identical bytes.

    Sizes and offsets are expected to differ (see the ordering note in cmd_pack), so this
    compares payloads by name rather than comparing the two files byte for byte.
    """
    a, b = Path(args.archive), Path(args.other)
    ea = {e.name: e for e in read_index(a)}
    eb = {e.name: e for e in read_index(b)}
    missing = sorted(set(ea) - set(eb))
    added = sorted(set(eb) - set(ea))
    if missing:
        print(f"MISSING from {b.name}: {len(missing)} entries, e.g. {missing[:3]}")
    if added:
        print(f"ADDED in {b.name}: {len(added)} entries, e.g. {added[:3]}")
    differing = []
    with a.open("rb") as fa, b.open("rb") as fb:
        for name in sorted(set(ea) & set(eb)):
            x, y = ea[name], eb[name]
            fa.seek(x.offset)
            fb.seek(y.offset)
            if fa.read(x.size) != fb.read(y.size):
                differing.append(name)
    print(f"{len(set(ea) & set(eb))} common entries, {len(differing)} differ")
    if differing:
        for n in differing[:10]:
            print(f"  differs: {n}")
    ok = not missing and not added and not differing
    print("IDENTICAL PAYLOADS" if ok else "DIFFERENCES FOUND")
    return 0 if ok else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("list", help="list an archive's contents")
    p.add_argument("archive")
    p.add_argument("-v", "--verbose", action="store_true")
    p.set_defaults(fn=cmd_list)

    p = sub.add_parser("extract", help="extract an archive to a directory")
    p.add_argument("archive")
    p.add_argument("out")
    p.set_defaults(fn=cmd_extract)

    p = sub.add_parser("pack", help="build an archive from a directory")
    p.add_argument("dir")
    p.add_argument("out")
    p.add_argument("--force", action="store_true", help="overwrite an existing output file")
    p.set_defaults(fn=cmd_pack)

    p = sub.add_parser("verify", help="compare two archives' payloads by entry name")
    p.add_argument("archive")
    p.add_argument("other")
    p.set_defaults(fn=cmd_verify)

    args = ap.parse_args()
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
