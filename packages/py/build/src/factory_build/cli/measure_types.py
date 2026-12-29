"""Prints how precisely every Python file is typed, as JSON, from mypy's own report.

`factory build codecharta` runs this.
"""

import json
import subprocess
import sys
import tempfile
from pathlib import Path

from factory_build._adapters.find_python_packages import find_source_folders
from factory_build._adapters.import_graph import find_files
from factory_build.services.read_type_precision import read_type_precision

if __name__ == "__main__":
    root = Path.cwd()
    with tempfile.TemporaryDirectory() as folder:
        mypy = [sys.executable, "-m", "mypy", "--any-exprs-report", folder, *find_source_folders(root)]
        # The program is this environment's own Python, and the arguments are the repository's source folders.
        subprocess.run(mypy, cwd=root, check=True, capture_output=True)  # noqa: S603
        precision = read_type_precision((Path(folder) / "any-exprs.txt").read_text())
    files = find_files(set(precision), root)
    print(json.dumps([{"path": files[module], "python_type_precision": precision[module]} for module in sorted(files)]))
