import tomllib
from pathlib import Path

import pytest

from factory_build._adapters.root_config import write_settings
from factory_build.types.setting import Setting

ROOT = Setting(table=("tool", "importlinter"), key="root_packages", value=["acme_config", "acme_shop"])
TIERS = Setting(table=("tool", "importlinter", "contracts"), named="Tiers", key="layers", value=["a", "b", "c"])
FAKES = Setting(
    file="ruff.toml",
    table=("lint", "flake8-tidy-imports"),
    key="banned-api",
    value={"acme_shop._adapters.fakes": {"msg": "Fakes are only for tests."}},
)


def test_writes_each_value_into_its_own_file_and_names_the_files_it_changed(repository: Path) -> None:
    assert write_settings(repository, [ROOT, TIERS, FAKES], check_only=False) == ["pyproject.toml", "ruff.toml"]

    config = (repository / "pyproject.toml").read_text()
    assert 'root_packages = ["acme_config", "acme_shop"]' in config
    # A long list gets one line for each item, and only the named contract changes.
    assert 'name = "Tiers"\nlayers = [\n    "a",\n    "b",\n    "c",\n]' in config
    assert "containers = []" in config
    ruff = tomllib.loads((repository / "ruff.toml").read_text())
    assert ruff["lint"]["flake8-tidy-imports"]["banned-api"] == FAKES.value


def test_leaves_everything_else_in_the_file_as_it_was_written(repository: Path) -> None:
    write_settings(repository, [ROOT], check_only=False)

    config = (repository / "pyproject.toml").read_text()
    assert "# Written by hand, and kept.\n[tool.importlinter]\ninclude_external_packages = true\n" in config


def test_changes_no_file_whose_values_are_right_whatever_their_layout(repository: Path) -> None:
    file = repository / "pyproject.toml"
    file.write_text(
        file.read_text().replace("root_packages = []", 'root_packages = [\n  "acme_config",\n  "acme_shop",\n]')
    )
    written = file.read_text()

    assert write_settings(repository, [ROOT], check_only=False) == []
    assert file.read_text() == written


def test_only_checks_when_asked_and_names_what_is_out_of_date(repository: Path) -> None:
    written = (repository / "pyproject.toml").read_text()

    with pytest.raises(SystemExit) as stopped:
        write_settings(repository, [ROOT, TIERS], check_only=True)

    assert str(stopped.value) == (
        "pyproject.toml is out of date (tool.importlinter.contracts.layers, tool.importlinter.root_packages). "
        "Run: factory build config"
    )
    assert (repository / "pyproject.toml").read_text() == written


def test_stops_when_a_file_it_writes_to_is_missing(repository: Path) -> None:
    (repository / "ruff.toml").unlink()

    with pytest.raises(SystemExit, match="ruff.toml is missing"):
        write_settings(repository, [FAKES], check_only=False)
