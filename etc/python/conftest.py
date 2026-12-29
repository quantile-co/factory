"""What every Python test shares. pytest loads this file by its name."""

import pytest


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    """The folder under `tests` says what kind of test it is: `factory test unit` runs only tests/unit."""
    for item in items:
        for kind in ("integration", "system", "e2e"):
            if f"/tests/{kind}/" in item.path.as_posix():
                item.add_marker(kind)
