"""What the tests of this package's adapters and entry points share: a small repository to read.

It has one app, one vertical domain with every ring and one horizontal domain. Its lists of package names are
empty, as in Factory's seeds, until a test fills them in.
"""

import runpy
import sys
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest

ROOT_CONFIG = """\
[tool.factory]
horizontal = ["acme_config"]

# Written by hand, and kept.
[tool.importlinter]
include_external_packages = true
root_packages = []

[[tool.importlinter.contracts]]
name = "Tiers"
layers = []

[[tool.importlinter.contracts]]
name = "Rings inside a domain"
containers = []

[[tool.importlinter.contracts]]
name = "Apps mount entry points"
source_modules = []
forbidden_modules = []

[[tool.importlinter.contracts]]
name = "No circles"
ancestors = []
"""

SHOP = "packages/py/shop/src/acme_shop"

FILES = {
    "pyproject.toml": ROOT_CONFIG,
    "ruff.toml": "[lint.flake8-tidy-imports.banned-api]\n",
    "apps/py/worker/pyproject.toml": '[project]\nname = "acme-worker"\n',
    "apps/py/worker/src/acme_worker/main.py": (
        "from acme_shop.jobs.save_order_job import save_order_job\n\n"
        'if __name__ == "__main__":\n    save_order_job("a", 100)\n'
    ),
    "packages/py/config/pyproject.toml": '[project]\nname = "acme-config"\n',
    "packages/py/config/src/acme_config/adapters/env.py": (
        'import os\n\n\ndef database_url() -> str:\n    return os.environ["DATABASE_URL"]\n'
    ),
    "packages/py/shop/pyproject.toml": '[project]\nname = "acme-shop"\n',
    f"{SHOP}/types/order.py": (
        "from dataclasses import dataclass\n\n\n@dataclass(frozen=True)\nclass Order:\n    id: str\n    cents: int\n"
    ),
    f"{SHOP}/services/orders.py": (
        "from typing import Protocol\n\nfrom acme_shop.types.order import Order\n\n\n"
        "class Orders(Protocol):\n    def save(self, order: Order) -> None: ...\n"
    ),
    f"{SHOP}/_adapters/sql_orders.py": (
        "from acme_shop.types.order import Order\n\n\n"
        "class SqlOrders:\n"
        "    def __init__(self, url: str) -> None:\n        self.url = url\n\n"
        "    def save(self, order: Order) -> None:\n        print(self.url, order.id)\n"
    ),
    f"{SHOP}/_adapters/fakes/fake_orders.py": (
        "from acme_shop.types.order import Order\n\n\n"
        "class FakeOrders:\n"
        "    def __init__(self) -> None:\n        self.saved: list[Order] = []\n\n"
        "    def save(self, order: Order) -> None:\n        self.saved.append(order)\n"
    ),
    f"{SHOP}/jobs/save_order_job.py": (
        "from acme_config.adapters.env import database_url\n"
        "from acme_shop._adapters.sql_orders import SqlOrders\n"
        "from acme_shop.types.order import Order\n\n\n"
        "def save_order_job(order_id: str, cents: int) -> None:\n"
        "    SqlOrders(database_url()).save(Order(id=order_id, cents=cents))\n"
    ),
}


@pytest.fixture
def repository(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    """The small repository, as the folder the test runs in, with its packages where Python finds them."""
    for name, text in FILES.items():
        file = tmp_path / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text, encoding="utf-8")
    sources = sorted(tmp_path.glob("*/py/*/src"))
    for source in sources:
        # Every folder from the package down is a Python package.
        for folder in [path for path in source.rglob("*") if path.is_dir()]:
            (folder / "__init__.py").touch()
        monkeypatch.syspath_prepend(str(source))
    monkeypatch.chdir(tmp_path)
    yield tmp_path
    # The next test gets a repository of its own, with packages of the same names.
    for module in [name for name in sys.modules if name.split(".")[0].startswith("acme_")]:
        del sys.modules[module]


@pytest.fixture
def run_module(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> Callable[..., str]:
    """Runs a module as `python -m` does, in this process, and returns what it printed."""

    def run(name: str, *arguments: str) -> str:
        monkeypatch.setattr(sys, "argv", [name, *arguments])
        runpy.run_module(name, run_name="__main__")
        return capsys.readouterr().out

    return run
