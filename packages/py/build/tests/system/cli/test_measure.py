import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

SHOP = "packages/py/shop/src/acme_shop"
JOB = f"{SHOP}/jobs/save_order_job.py"


def rows(printed: str) -> dict[str, dict[str, Any]]:
    """What a measure script printed, by the file each row is about."""
    return {row["path"]: row for row in json.loads(printed)}


def test_counts_the_syntax_of_every_file_but_the_folders_own(repository: Path, run_module: Callable[..., str]) -> None:
    numbers = rows(run_module("factory_build.cli.measure_syntax"))

    assert f"{SHOP}/types/__init__.py" not in numbers
    assert numbers[f"{SHOP}/services/orders.py"]["abstract_types"] == 1
    assert numbers[JOB]["adapters_built"] == 1
    assert numbers["packages/py/config/src/acme_config/adapters/env.py"]["environment_reads"] == 1
    assert (repository / JOB).is_file()


def test_counts_who_imports_each_file_across_packages(repository: Path, run_module: Callable[..., str]) -> None:
    numbers = rows(run_module("factory_build.cli.measure_imports"))

    order = numbers[f"{SHOP}/types/order.py"]
    # The port, both adapters and the job use the type, and it uses nothing of ours.
    assert (order["import_dependents"], order["import_dependencies"], order["import_instability"]) == (4, 0, 0)
    assert numbers[JOB]["import_dependencies"] == len(["env", "sql_orders", "order"])
    assert (repository / JOB).is_file()


def test_reads_how_precisely_each_file_is_typed_from_mypy(repository: Path, run_module: Callable[..., str]) -> None:
    (repository / SHOP / "services" / "loose.py").write_text(
        "from typing import Any\n\n\ndef first(items: Any) -> Any:\n    return items[0]\n"
    )

    numbers = rows(run_module("factory_build.cli.measure_types"))

    assert numbers[f"{SHOP}/types/order.py"]["python_type_precision"] == 100
    assert numbers[f"{SHOP}/services/loose.py"]["python_type_precision"] < 100


def test_counts_the_calls_of_a_method_that_an_adapter_defines(repository: Path, run_module: Callable[..., str]) -> None:
    numbers = rows(run_module("factory_build.cli.measure_adapter_calls"))

    # The job calls SqlOrders.save, and takes no outer type itself.
    assert numbers[JOB] == {
        "path": JOB,
        "outer_types_returned": 0,
        "outer_types_accepted": 0,
        "adapter_methods_called": 1,
    }
    assert numbers[f"{SHOP}/types/order.py"]["adapter_methods_called"] == 0
    # mypy's daemon is stopped and leaves nothing behind.
    assert not (repository / ".dmypy.json").exists()
