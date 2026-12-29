"""Prints counts from the syntax tree of every Python file, as JSON.

`factory build codecharta` runs this.
"""

import json
from pathlib import Path

from factory_build._adapters.find_python_packages import find_python_packages
from factory_build._adapters.measure_syntax import measure_syntax

if __name__ == "__main__":
    root = Path.cwd()
    numbers = []
    for package in find_python_packages(root):
        for file in sorted((root / package.folder / "src").rglob("*.py")):
            if file.name != "__init__.py":
                numbers.append(measure_syntax(file.relative_to(root).as_posix(), file.read_text()))
    print(json.dumps([each.model_dump() for each in numbers]))
