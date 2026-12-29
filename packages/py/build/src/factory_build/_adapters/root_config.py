import sys
from pathlib import Path
from typing import Any

import tomlkit

from factory_build.types.setting import Setting


def write_settings(root: Path, settings: list[Setting], *, check_only: bool) -> list[str]:
    """Puts the settings into their files at the root of the repository and leaves everything else as it is.

    Returns the names of the files it changed, so the caller can format them. A value that is already right is
    left as it is written, whatever its layout. With check_only, nothing is written: the program stops with an
    error if a value is out of date.
    """
    names = sorted({setting.file for setting in settings})
    return [
        name
        for name in names
        if _write(root / name, [setting for setting in settings if setting.file == name], check_only=check_only)
    ]


def _write(file: Path, settings: list[Setting], *, check_only: bool) -> bool:
    if not file.is_file():
        sys.exit(f"{file.name} is missing. Factory's Python seeds have it.")
    document = tomlkit.parse(file.read_text(encoding="utf-8"))
    stale = [setting for setting in settings if _current(document, setting) != setting.value]
    if not stale:
        return False
    if check_only:
        keys = ", ".join(sorted({".".join((*setting.table, setting.key)) for setting in stale}))
        sys.exit(f"{file.name} is out of date ({keys}). Run: factory build config")
    for setting in stale:
        _table(document, setting)[setting.key] = _value(setting)
    file.write_text(tomlkit.dumps(document), encoding="utf-8")
    return True


def _current(document: Any, setting: Setting) -> Any:  # noqa: ANN401, tomlkit's containers have no useful type
    value = _table(document, setting).get(setting.key)
    return value.unwrap() if hasattr(value, "unwrap") else value


def _table(document: Any, setting: Setting) -> Any:  # noqa: ANN401, tomlkit's containers have no useful type
    table = document
    for name in setting.table:
        table = table[name]
    if setting.named is None:
        return table
    return next(item for item in table if item["name"] == setting.named)


def _value(setting: Setting) -> Any:  # noqa: ANN401
    if isinstance(setting.value, dict):
        return setting.value
    items = tomlkit.array()
    items.extend(setting.value)
    # One per line once it gets long, so a change shows up as one line.
    items.multiline(len(setting.value) > 2)
    return items
