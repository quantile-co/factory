"""What the tests of this package's adapter and entry point share: a small repository whose tests they read."""

from pathlib import Path

import pytest

STOCK = "packages/py/stock"

FILES = {
    "pyproject.toml": '[tool.factory]\ndatabase = "acme_stock._adapters"\n',
    f"{STOCK}/pyproject.toml": '[project]\nname = "acme-stock"\n',
    f"{STOCK}/src/acme_stock/__init__.py": "",
    f"{STOCK}/src/acme_stock/types/__init__.py": "",
    f"{STOCK}/src/acme_stock/types/item.py": "COUNT = 3\n",
    f"{STOCK}/src/acme_stock/services/__init__.py": "",
    f"{STOCK}/src/acme_stock/services/count_items.py": "from acme_stock.types.item import COUNT\n",
    f"{STOCK}/src/acme_stock/_adapters/__init__.py": "",
    f"{STOCK}/src/acme_stock/_adapters/sql_items.py": "from acme_stock.types.item import COUNT\n",
    f"{STOCK}/src/acme_stock/jobs/__init__.py": "",
    f"{STOCK}/src/acme_stock/jobs/count_job.py": (
        "from acme_stock._adapters.sql_items import COUNT\nfrom acme_stock.services import count_items\n"
    ),
    f"{STOCK}/tests/unit/services/test_count_items.py": (
        "import json\n\nfrom acme_stock.services import count_items\nfrom acme_stock.types.item import COUNT\n"
    ),
    f"{STOCK}/tests/system/jobs/test_count_job.py": "import acme_stock.jobs.count_job\n",
    "apps/py/shelf/pyproject.toml": '[project]\nname = "acme-shelf"\n',
    "apps/py/shelf/src/acme_shelf/__init__.py": "",
}


@pytest.fixture
def repository(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The small repository, as the folder the test runs in, with its packages where Python finds them.

    Nothing here runs the repository's code: its imports are read from the files.
    """
    for path, text in FILES.items():
        file = tmp_path / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text, encoding="utf-8")
    for source in sorted(tmp_path.glob("*/py/*/src")):
        monkeypatch.syspath_prepend(str(source))
    monkeypatch.chdir(tmp_path)
    return tmp_path
