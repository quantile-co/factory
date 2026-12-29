from pathlib import Path

from factory_check._adapters.read_imports_of_tests import read_database_module, read_imports_of_tests

STOCK = "packages/py/stock"


def test_reads_each_test_file_with_its_package_and_the_kind_its_folder_says(repository: Path) -> None:
    found = [(test.path, test.package, test.kind) for test in read_imports_of_tests(repository)]

    assert found == [
        (f"{STOCK}/tests/system/jobs/test_count_job.py", "acme_stock", "system"),
        (f"{STOCK}/tests/unit/services/test_count_items.py", "acme_stock", "unit"),
    ]


def test_keeps_the_imports_of_our_own_modules_only(repository: Path) -> None:
    unit = read_imports_of_tests(repository)[1]

    # json is not ours. `from a import b` names a module when b is one.
    assert unit.imported == {"acme_stock.services", "acme_stock.services.count_items", "acme_stock.types.item"}


def test_follows_what_a_test_imports_to_everything_that_loads(repository: Path) -> None:
    system = read_imports_of_tests(repository)[0]

    assert system.imported == {"acme_stock.jobs.count_job"}
    assert {"acme_stock._adapters.sql_items", "acme_stock.types.item"} <= system.reached


def test_reads_the_module_that_talks_to_the_database_when_one_is_named(repository: Path) -> None:
    assert read_database_module(repository) == "acme_stock._adapters"

    (repository / "pyproject.toml").write_text("[tool.factory]\nhorizontal = []\n")

    assert read_database_module(repository) is None
