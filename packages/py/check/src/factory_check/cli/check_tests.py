"""Fails when a test imports what it should not, or is in the wrong folder. The python-tests check runs this.

- A test imports what another package keeps to itself.
- A unit test loads code that needs the database, when the repository names that code.
- A unit test is about an adapter.
"""

import sys
from pathlib import Path

from factory_check._adapters.read_imports_of_tests import read_database_module, read_imports_of_tests
from factory_check.services.check_tests import (
    find_database_imports,
    find_misplaced_unit_tests,
    find_private_imports,
)

if __name__ == "__main__":
    root = Path.cwd()
    tests = read_imports_of_tests(root)
    database = read_database_module(root)
    found = [
        *find_private_imports(tests),
        *(find_database_imports(tests, database) if database else []),
        *find_misplaced_unit_tests(tests),
    ]
    for line in found:
        print(line)
    print(f"{len(tests)} Python test files, {len(found)} that are not allowed.")
    sys.exit(1 if found else 0)
