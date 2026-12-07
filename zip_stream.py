"""Async pure-Python on-the-fly streaming ZIP archive generator (ZIP_STORED + ZIP64)."""

import struct
import time
import zlib
from typing import AsyncIterable, Iterable

ZIP64_LIMIT = 0xFFFFFFFF
FLAG_DATA_DESCRIPTOR_UTF8 = 0x0808  # Bit 3 (data descriptor) | Bit 11 (UTF-8 filename)


def _dos_time_date() -> tuple[int, int]:
    t = time.localtime()
    dos_time = (t.tm_hour << 11) | (t.tm_min << 5) | (t.tm_sec // 2)
    year = max(1980, t.tm_year)
    dos_date = ((year - 1980) << 9) | (t.tm_mon << 5) | t.tm_mday
    return dos_time, dos_date


async def stream_zip_archive(
    response,
    entries: Iterable[tuple[str, int, AsyncIterable[bytes]]],
) -> None:
    """
    Stream entries directly into an aiohttp StreamResponse as an uncompressed ZIP archive.

    Each entry is (arcname, expected_size, async_chunk_iterator).
    Uses ZIP_STORED (zero CPU bottleneck) and data descriptors (bit 3) so streaming starts immediately.
    Automatically emits ZIP64 extra fields and descriptors whenever size or offset exceeds 4 GiB.
    """
    dos_time, dos_date = _dos_time_date()
    central_dir: list[bytes] = []
    offset = 0

    for raw_name, expected_size, chunk_iter in entries:
        arcname = raw_name.replace("\\", "/").lstrip("/")
        name_bytes = arcname.encode("utf-8")
        use_zip64 = expected_size >= ZIP64_LIMIT or offset >= ZIP64_LIMIT
        ver_needed = 45 if use_zip64 else 20

        local_extra = b""
        if use_zip64:
            # ZIP64 extra field placeholder (uncompressed=0, compressed=0 because data descriptor follows)
            local_extra = struct.pack("<HHQQ", 0x0001, 16, 0, 0)

        local_header = (
            struct.pack(
                "<IHHHHHIIIHH",
                0x04034B50,
                ver_needed,
                FLAG_DATA_DESCRIPTOR_UTF8,
                0,  # ZIP_STORED
                dos_time,
                dos_date,
                0,  # crc32 in data descriptor
                0,  # compressed size in data descriptor
                0,  # uncompressed size in data descriptor
                len(name_bytes),
                len(local_extra),
            )
            + name_bytes
            + local_extra
        )

        entry_offset = offset
        await response.write(local_header)
        offset += len(local_header)

        crc = 0
        size = 0
        async for chunk in chunk_iter:
            if not chunk:
                continue
            crc = zlib.crc32(chunk, crc)
            size += len(chunk)
            await response.write(chunk)
            offset += len(chunk)

        crc &= 0xFFFFFFFF
        if size >= ZIP64_LIMIT and not use_zip64:
            # Fallback safety if actual bytes grew past 4 GiB unexpectedly
            use_zip64 = True
            ver_needed = 45

        if use_zip64:
            descriptor = struct.pack("<IIQQ", 0x08074B50, crc, size, size)
        else:
            descriptor = struct.pack("<IIII", 0x08074B50, crc, size, size)
        await response.write(descriptor)
        offset += len(descriptor)

        cd_extra_vals: list[int] = []
        cd_size = size
        cd_offset = entry_offset
        if size >= ZIP64_LIMIT:
            cd_extra_vals.extend([size, size])
            cd_size = ZIP64_LIMIT
        if entry_offset >= ZIP64_LIMIT:
            cd_extra_vals.append(entry_offset)
            cd_offset = ZIP64_LIMIT

        cd_extra = b""
        if cd_extra_vals:
            ver_needed = 45
            cd_extra = struct.pack("<HH", 0x0001, 8 * len(cd_extra_vals)) + b"".join(
                struct.pack("<Q", v) for v in cd_extra_vals
            )

        cd_header = (
            struct.pack(
                "<IHHHHHHIIIHHHHHII",
                0x02014B50,
                (3 << 8) | ver_needed,  # version made by (Unix)
                ver_needed,
                FLAG_DATA_DESCRIPTOR_UTF8,
                0,  # ZIP_STORED
                dos_time,
                dos_date,
                crc,
                cd_size,
                cd_size,
                len(name_bytes),
                len(cd_extra),
                0,  # comment length
                0,  # disk number start
                0,  # internal attrs
                0,  # external attrs
                cd_offset,
            )
            + name_bytes
            + cd_extra
        )
        central_dir.append(cd_header)

    cd_start = offset
    cd_blob = b"".join(central_dir)
    if cd_blob:
        await response.write(cd_blob)
        offset += len(cd_blob)
    cd_total_size = len(cd_blob)
    num_entries = len(central_dir)

    need_zip64_eocd = (
        num_entries >= 0xFFFF or cd_total_size >= ZIP64_LIMIT or cd_start >= ZIP64_LIMIT
    )
    if need_zip64_eocd:
        zip64_eocd_offset = offset
        zip64_eocd = struct.pack(
            "<IQHHIIQQQQ",
            0x06064B50,
            44,
            45,
            45,
            0,
            0,
            num_entries,
            num_entries,
            cd_total_size,
            cd_start,
        )
        zip64_locator = struct.pack("<IIQI", 0x07064B50, 0, zip64_eocd_offset, 1)
        await response.write(zip64_eocd + zip64_locator)

    eocd = struct.pack(
        "<IHHHHIIH",
        0x06054B50,
        0,
        0,
        min(num_entries, 0xFFFF),
        min(num_entries, 0xFFFF),
        min(cd_total_size, ZIP64_LIMIT),
        min(cd_start, ZIP64_LIMIT),
        0,
    )
    await response.write(eocd)
