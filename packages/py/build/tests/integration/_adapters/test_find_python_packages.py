from pathlib import Path

import pytest

from factory_build._adapters.find_python_packages import find_python_packages, find_source_folders


def test_finds_every_package_with_its_tier_sorted_by_the_name_code_imports(repository: Path) -> None:
    found = [(package.module, package.folder, package.tier) for package in find_python_packages(repository)]

    assert found == [
        ("acme_config", "packages/py/config", "horizontal"),
        ("acme_shop", "packages/py/shop", "vertical"),
        ("acme_worker", "apps/py/worker", "app"),
    ]


def test_reads_the_rings_a_package_has_and_where_its_fakes_are(repository: Path) -> None:
    config, shop, _ = find_python_packages(repository)

    assert shop.top_level_folders == {"types", "services", "_adapters", "jobs"}
    assert (shop.fakes, config.fakes) == ("acme_shop._adapters.fakes", None)


def test_stops_when_a_horizontal_domain_is_listed_that_does_not_exist(repository: Path) -> None:
    (repository / "pyproject.toml").write_text('[tool.factory]\nhorizontal = ["acme_config", "acme_queues"]\n')

    with pytest.raises(SystemExit, match="horizontal domains that don't exist: acme_queues"):
        find_python_packages(repository)


def test_names_the_source_folder_of_each_package_the_repository_has(repository: Path) -> None:
    assert find_source_folders(repository) == [
        "apps/py/worker/src",
        "packages/py/config/src",
        "packages/py/shop/src",
    ]

    (repository / "apps").rename(repository / "elsewhere")

    assert find_source_folders(repository) == ["packages/py/config/src", "packages/py/shop/src"]
