import tomllib
from collections.abc import Callable
from pathlib import Path

import pytest

GENERATE = "factory_build.cli.generate_config"


def test_fills_in_the_lists_of_package_names_and_prints_the_files_it_changed(
    repository: Path, run_module: Callable[..., str]
) -> None:
    assert run_module(GENERATE) == "pyproject.toml\nruff.toml\n"

    linter = tomllib.loads((repository / "pyproject.toml").read_text())["tool"]["importlinter"]
    contracts = {contract["name"]: contract for contract in linter["contracts"]}
    assert linter["root_packages"] == ["acme_config", "acme_shop", "acme_worker"]
    assert contracts["Tiers"]["layers"] == ["acme_worker", "acme_shop", "acme_config"]
    assert contracts["Rings inside a domain"]["containers"] == ["acme_config", "acme_shop"]
    assert contracts["Apps mount entry points"]["source_modules"] == ["acme_worker"]
    assert contracts["Apps mount entry points"]["forbidden_modules"] == ["acme_shop.types", "acme_shop.services"]


def test_bans_the_fakes_of_every_package_that_has_them_in_ruffs_own_file(
    repository: Path, run_module: Callable[..., str]
) -> None:
    run_module(GENERATE)

    banned = tomllib.loads((repository / "ruff.toml").read_text())["lint"]["flake8-tidy-imports"]["banned-api"]
    assert banned == {"acme_shop._adapters.fakes": {"msg": "Fakes are only for tests."}}


def test_prints_only_the_file_whose_list_is_out_of_date(repository: Path, run_module: Callable[..., str]) -> None:
    run_module(GENERATE)
    (repository / "packages/py/shop/src/acme_shop/_adapters/fakes/fake_orders.py").unlink()
    (repository / "packages/py/shop/src/acme_shop/_adapters/fakes/__init__.py").unlink()
    (repository / "packages/py/shop/src/acme_shop/_adapters/fakes").rmdir()

    assert run_module(GENERATE) == "ruff.toml\n"


def test_prints_nothing_once_the_lists_are_up_to_date(repository: Path, run_module: Callable[..., str]) -> None:
    run_module(GENERATE)
    written = (repository / "pyproject.toml").read_text()

    assert run_module(GENERATE) == ""
    assert run_module(GENERATE, "--check") == ""
    assert (repository / "pyproject.toml").read_text() == written


def test_check_writes_nothing_and_stops_on_a_list_that_is_out_of_date(
    repository: Path, run_module: Callable[..., str]
) -> None:
    written = (repository / "pyproject.toml").read_text()

    with pytest.raises(SystemExit, match=r"pyproject.toml is out of date .*Run: factory build config"):
        run_module(GENERATE, "--check")

    assert (repository / "pyproject.toml").read_text() == written
