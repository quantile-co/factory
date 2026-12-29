from pathlib import Path

from factory_build._adapters.find_python_packages import find_python_packages
from factory_build._adapters.import_graph import find_files, read_imports

SHOP = "packages/py/shop/src/acme_shop"


def test_reads_what_each_module_imports_of_ours_across_packages(repository: Path) -> None:
    imports = read_imports(find_python_packages(repository))

    assert imports["acme_shop.jobs.save_order_job"] == {
        "acme_config.adapters.env",
        "acme_shop._adapters.sql_orders",
        "acme_shop.types.order",
    }
    assert imports["acme_worker.main"] == {"acme_shop.jobs.save_order_job"}


def test_keeps_a_library_and_leaves_out_the_standard_library(repository: Path) -> None:
    order = repository / SHOP / "types" / "order.py"
    order.write_text("import pydantic\n" + order.read_text())

    # The file also imports dataclasses.
    assert read_imports(find_python_packages(repository))["acme_shop.types.order"] == {"pydantic"}


def test_finds_the_file_of_a_module_from_the_root_and_none_for_a_folder(repository: Path) -> None:
    files = find_files({"acme_shop.types.order", "acme_shop.types", "acme_worker.main"}, repository)

    assert files == {
        "acme_shop.types.order": f"{SHOP}/types/order.py",
        "acme_worker.main": "apps/py/worker/src/acme_worker/main.py",
    }
