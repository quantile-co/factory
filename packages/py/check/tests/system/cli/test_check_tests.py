import runpy
from pathlib import Path

import pytest

STOCK = "packages/py/stock"


def add_test(repository: Path, path: str, text: str) -> None:
    """Writes one more test file into the repository."""
    file = repository / path
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(text, encoding="utf-8")


def check(capsys: pytest.CaptureFixture[str]) -> tuple[int | str | None, list[str]]:
    """Runs the script as `python -m` does: what it exits with and the lines it printed."""
    with pytest.raises(SystemExit) as stopped:
        runpy.run_module("factory_check.cli.check_tests", run_name="__main__")
    return stopped.value.code, capsys.readouterr().out.splitlines()


@pytest.mark.usefixtures("repository")
def test_passes_a_repository_whose_tests_are_in_the_right_place(capsys: pytest.CaptureFixture[str]) -> None:
    assert check(capsys) == (0, ["2 Python test files, 0 that are not allowed."])


def test_fails_a_unit_test_that_loads_the_code_the_repository_names_as_the_database(
    repository: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    add_test(repository, f"{STOCK}/tests/unit/jobs/test_count_job.py", "from acme_stock.jobs import count_job\n")

    assert check(capsys) == (
        1,
        [
            f"{STOCK}/tests/unit/jobs/test_count_job.py is a unit test and loads acme_stock._adapters.sql_items, "
            "which needs the database",
            "3 Python test files, 1 that are not allowed.",
        ],
    )


def test_fails_a_test_of_another_packages_private_folder_and_a_unit_test_of_an_adapter(
    repository: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    add_test(repository, "apps/py/shelf/tests/system/test_shelf.py", "from acme_stock._adapters import sql_items\n")
    add_test(repository, f"{STOCK}/tests/unit/_adapters/test_sql_items.py", "import json\n")

    status, lines = check(capsys)

    assert status == 1
    assert lines[:-1] == [
        "apps/py/shelf/tests/system/test_shelf.py imports acme_stock._adapters, which is private to its package",
        "apps/py/shelf/tests/system/test_shelf.py imports acme_stock._adapters.sql_items, "
        "which is private to its package",
        f"{STOCK}/tests/unit/_adapters/test_sql_items.py tests an adapter, so it belongs in tests/integration",
    ]
