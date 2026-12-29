from factory_build.types.python_package import PythonPackage
from factory_build.types.setting import Setting


def ban_fakes(packages: list[PythonPackage]) -> list[Setting]:
    """Ruff's list of modules that only tests may import: the fakes folder of every package that has one.

    Ruff reads ruff.toml and then leaves pyproject.toml out, so the list is written where its other rules are.
    """
    banned = {package.fakes: {"msg": "Fakes are only for tests."} for package in packages if package.fakes}
    return [Setting(file="ruff.toml", table=("lint", "flake8-tidy-imports"), key="banned-api", value=banned)]
