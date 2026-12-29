"""Prints what the types say about every Python file, as JSON.

`factory build codecharta` runs this.

The signatures come from the annotations. For the calls, `ast` finds every `something.method(...)`
and mypy's daemon says where that method is defined: `dmypy inspect --show definition`.
"""

import ast
import json
import subprocess
import sys
from pathlib import Path

from factory_build._adapters.find_python_packages import find_python_packages, find_source_folders
from factory_build._adapters.measure_signatures import measure_signatures
from factory_build.services.find_adapter_calls import is_defined_in_an_adapter

DMYPY = [sys.executable, "-m", "mypy.dmypy"]


def dmypy(*arguments: str) -> str:
    # The program is this environment's own Python, and the arguments are paths of the repository's files.
    return subprocess.run([*DMYPY, *arguments], capture_output=True, text=True, check=False).stdout  # noqa: S603


def method_calls(tree: ast.Module) -> list[ast.Attribute]:
    """The `something.method` of every call, except the body of a lambda, which hands the method on."""
    handed_on = {id(node.body) for node in ast.walk(tree) if isinstance(node, ast.Lambda)}
    calls = [node for node in ast.walk(tree) if isinstance(node, ast.Call) and id(node) not in handed_on]
    return [call.func for call in calls if isinstance(call.func, ast.Attribute)]


if __name__ == "__main__":
    root = Path.cwd()
    dmypy("run", "--export-types", "--", *find_source_folders(root))
    packages = find_python_packages(root)
    ours = {package.module for package in packages}
    numbers = []
    try:
        for package in packages:
            for file in sorted((root / package.folder / "src").rglob("*.py")):
                if file.name == "__init__.py":
                    continue
                path = file.relative_to(root).as_posix()
                text = file.read_text()
                called = 0
                for method in method_calls(ast.parse(text)):
                    place = f"{path}:{method.end_lineno}:{method.end_col_offset}"
                    called += is_defined_in_an_adapter(dmypy("inspect", "--show", "definition", place))
                numbers.append(measure_signatures(path, text, ours, adapter_methods_called=called))
    finally:
        dmypy("stop")
        (root / ".dmypy.json").unlink(missing_ok=True)
    print(json.dumps([each.model_dump() for each in numbers]))
