from typing import Literal

from pydantic import BaseModel

SettingFile = Literal["pyproject.toml", "ruff.toml"]


class Setting(BaseModel):
    """One value in a config file at the root of the repository that is worked out from the packages."""

    file: SettingFile = "pyproject.toml"
    table: tuple[str, ...]  # ("tool", "importlinter")
    # For a list of tables, such as the contracts of Import Linter: the name of the one to change.
    named: str | None = None
    key: str
    value: list[str] | dict[str, dict[str, str]]
