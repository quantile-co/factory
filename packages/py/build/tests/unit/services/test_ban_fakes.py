from factory_build.services.ban_fakes import ban_fakes
from factory_build.types.python_package import PythonPackage


def package(module: str, fakes: str | None) -> PythonPackage:
    return PythonPackage(
        module=module, folder=f"packages/py/{module}", tier="vertical", top_level_folders=frozenset(), fakes=fakes
    )


def test_only_packages_with_fakes_are_listed() -> None:
    packages = [package("acme_anomalies", "acme_anomalies._adapters.fakes"), package("acme_config", None)]

    assert ban_fakes(packages)[0].value == {"acme_anomalies._adapters.fakes": {"msg": "Fakes are only for tests."}}


def test_the_list_goes_where_ruff_reads_its_rules() -> None:
    assert ban_fakes([])[0].file == "ruff.toml"
