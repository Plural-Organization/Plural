"""The one name a file has on this computer. Rules about folders compare names, so a path is named
here before it is judged."""

import ctypes
import os
import sys
from functools import cache
from pathlib import Path
from typing import Final

_FULL_PATH: Final = 0x08000000  # ATTR_CMN_FULLPATH
_MAX_PATH: Final = 1024


def real_path(path: Path) -> Path:
    """The path as the disk has it. Links are followed; and macOS opens one folder under many
    names, `/users/me`, `/System/Volumes/Data/Users/me` and `/.vol/<disk>/<number>` all being
    `/Users/me`, so there the disk is asked for the name of the folder."""
    # Not `Path.resolve`: before Python 3.13 it raises where links go round in a ring.
    found = Path(os.path.realpath(path))
    if sys.platform != "darwin":
        return found
    # A folder has one name. A file may have several, and could be told under another of them.
    place = found if found.is_dir() else found.parent
    while (name := _name_on_disk(place)) is None:
        if place == place.parent:
            return found
        place = place.parent
    return Path(name) / found.relative_to(place)


class _Attributes(ctypes.Structure):
    """`struct attrlist` of <sys/attr.h>."""

    _fields_ = (
        ("count", ctypes.c_ushort),
        ("reserved", ctypes.c_uint16),
        ("common", ctypes.c_uint32),
        ("volume", ctypes.c_uint32),
        ("directory", ctypes.c_uint32),
        ("file", ctypes.c_uint32),
        ("fork", ctypes.c_uint32),
    )


class _Answer(ctypes.Structure):
    _fields_ = (
        ("size", ctypes.c_uint32),
        # Where the text starts, counted from here, and its length with the closing zero.
        ("start", ctypes.c_int32),
        ("length", ctypes.c_uint32),
        ("text", ctypes.c_char * (_MAX_PATH + 8)),
    )


@cache
def _system() -> ctypes.CDLL:
    return ctypes.CDLL(None)


def _name_on_disk(folder: Path) -> str | None:
    wanted = _Attributes(count=5, common=_FULL_PATH)
    answer = _Answer()
    given = os.fsencode(folder)
    if _system().getattrlist(
        given, ctypes.byref(wanted), ctypes.byref(answer), ctypes.sizeof(answer), 0
    ):
        return None  # Not there, or not to be looked at.
    return os.fsdecode(answer.text)
