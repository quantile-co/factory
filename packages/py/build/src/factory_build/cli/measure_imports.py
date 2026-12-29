"""Prints what the imports say about every Python file, as JSON.

`factory build codecharta` runs this.
"""

import json
from pathlib import Path

from factory_build._adapters.find_python_packages import find_python_packages
from factory_build._adapters.import_graph import find_files, read_imports
from factory_build.services.measure_imports import measure_imports

if __name__ == "__main__":
    root = Path.cwd()
    imports = read_imports(find_python_packages(root))
    numbers = measure_imports(imports, find_files(set(imports), root))
    print(json.dumps([each.model_dump() for each in numbers]))
