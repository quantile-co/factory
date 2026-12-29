from factory_check.types.imports_of_test import ImportsOfTest


def find_private_imports(tests: list[ImportsOfTest]) -> list[str]:
    """Tests that import what another package keeps to itself: a module below a folder that starts with an underscore.

    A test may use the private folders of its own package. Import Linter says the same about the packages
    themselves, and cannot see the tests.
    """
    return [
        f"{test.path} imports {module}, which is private to its package"
        for test in tests
        for module in sorted(test.imported)
        if not module.startswith(f"{test.package}.") and any(part.startswith("_") for part in module.split("."))
    ]


def find_database_imports(tests: list[ImportsOfTest], database: str) -> list[str]:
    """Unit tests that load code which talks to the database, directly or through what they import.

    `database` is the module that code is in. A unit test checks logic with fakes, and needs nothing running.
    """
    return [
        f"{test.path} is a unit test and loads {module}, which needs the database"
        for test in tests
        if test.kind == "unit"
        for module in sorted(test.reached)
        if module == database or module.startswith(f"{database}.")
    ]


def find_misplaced_unit_tests(tests: list[ImportsOfTest]) -> list[str]:
    """Unit tests of an adapter. An adapter is tested against the real thing it talks to: an integration test.

    The folders under tests/unit mirror the package, so the folder says what a test is about.
    """
    return [
        f"{test.path} tests an adapter, so it belongs in tests/integration"
        for test in tests
        if test.kind == "unit" and {"adapters", "_adapters"} & set(test.path.split("/"))
    ]
