import sys
import tomllib
from pathlib import Path

from factory_build.types.python_package import PythonPackage, Tier


def find_python_packages(root: Path) -> list[PythonPackage]:
    """Every package in apps/py/ and packages/py/, sorted by module name.

    A package in apps/py/ is an app. `[tool.factory] horizontal` in the root pyproject.toml lists the
    horizontal domains. Every other package is a vertical domain.
    """
    root_config = tomllib.loads((root / "pyproject.toml").read_text(encoding="utf-8"))
    horizontal: set[str] = set(root_config.get("tool", {}).get("factory", {}).get("horizontal", []))
    found = [
        _read(root, file, "app" if place == "apps" else "vertical")
        for place in ("apps", "packages")
        for file in (root / place / "py").glob("*/pyproject.toml")
    ]
    unknown = horizontal - {package.module for package in found}
    if unknown:
        sys.exit(f"pyproject.toml lists horizontal domains that don't exist: {', '.join(sorted(unknown))}")
    placed = [
        package.model_copy(update={"tier": "horizontal"}) if package.module in horizontal else package
        for package in found
    ]
    return sorted(placed, key=lambda package: package.module)


def find_source_folders(root: Path) -> list[str]:
    """The src folder of every package, from the root: what a tool is given that reads all of our code.

    The folders above them are no use to such a tool. A repository may lack apps/py or packages/py, and a tool
    fails on a missing folder. They also hold the tests, where two packages may each have a conftest.py.
    """
    return sorted(
        folder.relative_to(root).as_posix()
        for place in ("apps", "packages")
        for folder in (root / place / "py").glob("*/src")
        if folder.is_dir()
    )


def _read(root: Path, file: Path, tier: Tier) -> PythonPackage:
    module = str(tomllib.loads(file.read_text(encoding="utf-8"))["project"]["name"]).replace("-", "_")
    source = file.parent / "src" / module
    folders = frozenset(path.name for path in source.iterdir() if path.is_dir() and path.name != "__pycache__")
    with_fakes = [name for name in ("adapters", "_adapters") if (source / name / "fakes").is_dir()]
    return PythonPackage(
        module=module,
        folder=file.parent.relative_to(root).as_posix(),
        tier=tier,
        top_level_folders=folders,
        fakes=f"{module}.{with_fakes[0]}.fakes" if with_fakes else None,
    )
