from factory_check.services.check_tests import (
    find_database_imports,
    find_misplaced_unit_tests,
    find_private_imports,
)
from factory_check.types.imports_of_test import ImportsOfTest


def imports_of(kind: str, imported: set[str], reached: set[str] | None = None) -> ImportsOfTest:
    return ImportsOfTest(
        path=f"packages/py/anomalies/tests/{kind}/test_it.py",
        package="acme_anomalies",
        kind=kind,
        imported=frozenset(imported),
        reached=frozenset(reached or imported),
    )


def test_a_test_may_use_the_private_folders_of_its_own_package_only() -> None:
    own = imports_of("unit", {"acme_anomalies._adapters.fakes.fake_anomaly_reporter"})
    other = imports_of("unit", {"acme_queues._scripts.generate", "acme_queues.types.job_contract"})

    assert find_private_imports([own, other]) == [
        "packages/py/anomalies/tests/unit/test_it.py imports acme_queues._scripts.generate, "
        "which is private to its package"
    ]


def test_a_unit_test_may_not_reach_the_database_and_other_kinds_may() -> None:
    reached = {"acme_anomalies.jobs.detect", "acme_queues.adapters.start_worker"}
    unit = imports_of("unit", {"acme_anomalies.jobs.detect"}, reached)
    system = imports_of("system", {"acme_anomalies.jobs.detect"}, reached)
    pure = imports_of("unit", {"acme_queues.adapters_of_nothing"})

    assert find_database_imports([unit, system, pure], "acme_queues.adapters") == [
        "packages/py/anomalies/tests/unit/test_it.py is a unit test and loads "
        "acme_queues.adapters.start_worker, which needs the database"
    ]


def test_a_unit_test_of_an_adapter_belongs_with_the_integration_tests() -> None:
    def at(path: str, kind: str) -> ImportsOfTest:
        return imports_of(kind, set()).model_copy(update={"path": path})

    tests = [
        at("packages/py/config/tests/unit/adapters/test_env.py", "unit"),
        at("packages/py/anomalies/tests/unit/_adapters/test_reporter.py", "unit"),
        at("packages/py/config/tests/integration/adapters/test_env.py", "integration"),
        at("packages/py/anomalies/tests/unit/services/test_adapters.py", "unit"),
    ]

    assert [line.split(" ")[0] for line in find_misplaced_unit_tests(tests)] == [
        "packages/py/config/tests/unit/adapters/test_env.py",
        "packages/py/anomalies/tests/unit/_adapters/test_reporter.py",
    ]
