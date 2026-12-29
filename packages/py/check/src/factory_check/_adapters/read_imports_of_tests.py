import ast
import tomllib
from pathlib import Path

import grimp

from factory_check.types.imports_of_test import ImportsOfTest


def read_imports_of_tests(root: Path) -> list[ImportsOfTest]:
    """Every test file of every package, with the modules of ours it imports and what those reach."""
    packages = _packages(root)
    graph = grimp.build_graph(*packages)
    tests = []
    for module, package in packages.items():
        folder = package / "tests"
        for file in sorted(folder.rglob("test_*.py")):
            imported = frozenset(name for name in _imports(file) if name in graph.modules)
            reached = frozenset().union(imported, *(graph.find_upstream_modules(name) for name in imported))
            tests.append(
                ImportsOfTest(
                    path=file.relative_to(root).as_posix(),
                    package=module,
                    kind=file.relative_to(folder).parts[0],
                    imported=imported,
                    reached=reached,
                )
            )
    return tests


def read_database_module(root: Path) -> str | None:
    """The module that talks to the database, when `[tool.factory] database` in the root pyproject.toml names one."""
    config = tomllib.loads((root / "pyproject.toml").read_text(encoding="utf-8"))
    database = config.get("tool", {}).get("factory", {}).get("database")
    return str(database) if database else None


def _packages(root: Path) -> dict[str, Path]:
    """The folder of every package in apps/py/ and packages/py/, by the name code imports it by."""
    files = sorted(file for place in ("apps", "packages") for file in (root / place / "py").glob("*/pyproject.toml"))
    return {_module(file): file.parent for file in files}


def _module(file: Path) -> str:
    return str(tomllib.loads(file.read_text(encoding="utf-8"))["project"]["name"]).replace("-", "_")


def _imports(file: Path) -> set[str]:
    """The modules a file names in `import a.b` and `from a.b import c`. `c` may be a module too."""
    modules: set[str] = set()
    for node in ast.walk(ast.parse(file.read_text())):
        if isinstance(node, ast.Import):
            modules.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            modules.add(node.module)
            modules.update(f"{node.module}.{alias.name}" for alias in node.names)
    return modules
