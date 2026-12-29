"""Fills in the lists that are worked out from the repository's Python packages.

Import Linter's lists of package names go into the root pyproject.toml, and Ruff's list of fakes into the root
ruff.toml. `factory build config` runs this. With --check nothing is written: it stops when a list is out of date.
"""

import sys
from pathlib import Path

from factory_build._adapters.find_python_packages import find_python_packages
from factory_build._adapters.root_config import write_settings
from factory_build.services.ban_fakes import ban_fakes
from factory_build.services.list_contract_settings import list_contract_settings

if __name__ == "__main__":
    root = Path.cwd()
    packages = find_python_packages(root)
    settings = [*list_contract_settings(packages), *ban_fakes(packages)]
    changed = write_settings(root, settings, check_only="--check" in sys.argv)
    # One line for each file that changed: `factory build config` formats those.
    print(*changed, sep="\n", end="\n" if changed else "")
