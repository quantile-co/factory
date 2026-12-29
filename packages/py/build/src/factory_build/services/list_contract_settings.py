from factory_build.types.python_package import PythonPackage
from factory_build.types.setting import Setting

CONTRACTS = ("tool", "importlinter", "contracts")
# The rings of a vertical domain that an app may not import. It mounts entry points only.
NOT_FOR_APPS = ("types", "services", "utils")


def list_contract_settings(packages: list[PythonPackage]) -> list[Setting]:
    """The lists of package names that Import Linter needs. The rules themselves are written by hand."""
    apps = [package.module for package in packages if package.tier == "app"]
    vertical = [package for package in packages if package.tier == "vertical"]
    horizontal = [package.module for package in packages if package.tier == "horizontal"]
    domains = [package.module for package in packages if package.tier != "app"]
    tiers = [
        " | ".join(apps),  # apps never use each other
        " : ".join(package.module for package in vertical),  # a vertical domain may use one it lists
        " : ".join(horizontal),
    ]
    not_for_apps = [
        f"{package.module}.{folder}"
        for package in vertical
        for folder in NOT_FOR_APPS
        if folder in package.top_level_folders
    ]
    return [
        Setting(table=("tool", "importlinter"), key="root_packages", value=[package.module for package in packages]),
        Setting(table=CONTRACTS, named="Tiers", key="layers", value=[tier for tier in tiers if tier]),
        Setting(table=CONTRACTS, named="Rings inside a domain", key="containers", value=domains),
        Setting(table=CONTRACTS, named="Apps mount entry points", key="source_modules", value=apps),
        Setting(table=CONTRACTS, named="Apps mount entry points", key="forbidden_modules", value=not_for_apps),
        Setting(table=CONTRACTS, named="No circles", key="ancestors", value=[package.module for package in packages]),
    ]
