import importlib.util
import sys
from pathlib import Path

import grimp

from factory_build.types.python_package import PythonPackage


def read_imports(packages: list[PythonPackage]) -> dict[str, set[str]]:
    """Which modules each of our modules imports, third-party ones included.

    The standard library is left out.
    """
    graph = grimp.build_graph(*[package.module for package in packages], include_external_packages=True)
    ours = {module for module in graph.modules if not graph.is_module_squashed(module)}
    return {module: {other for other in _imported_by(graph, module) if not _is_standard(other)} for module in ours}


def _imported_by(graph: grimp.ImportGraph, module: str) -> set[str]:
    return set(graph.find_modules_directly_imported_by(module))


def find_files(modules: set[str], root: Path) -> dict[str, str]:
    """The file of each module, from the root of the repository. A package folder itself has none."""
    files = {}
    for module in modules:
        spec = importlib.util.find_spec(module)
        if spec and spec.origin and not spec.origin.endswith("__init__.py"):
            files[module] = Path(spec.origin).relative_to(root).as_posix()
    return files


def _is_standard(module: str) -> bool:
    return module.split(".")[0] in sys.stdlib_module_names
