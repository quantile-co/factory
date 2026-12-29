from inline_snapshot import external_file

from factory_build.services.list_contract_settings import list_contract_settings
from factory_build.types.python_package import PythonPackage


def package(module: str, tier: str, folders: set[str]) -> PythonPackage:
    return PythonPackage.model_validate(
        {"module": module, "folder": f"packages/py/{module}", "tier": tier, "top_level_folders": folders, "fakes": None}
    )


PACKAGES = [
    package("acme_anomalies", "vertical", {"types", "services", "_adapters", "jobs"}),
    package("acme_config", "horizontal", {"adapters"}),
    package("acme_queues", "horizontal", {"adapters", "types"}),
    package("acme_worker", "app", set()),
]


def value_of(key: str, named: str | None = None) -> object:
    return next(s.value for s in list_contract_settings(PACKAGES) if s.key == key and s.named == named)


def test_tiers_go_from_apps_down_to_horizontal_domains() -> None:
    assert value_of("layers", "Tiers") == ["acme_worker", "acme_anomalies", "acme_config : acme_queues"]


def test_rings_apply_to_domains_and_not_to_apps() -> None:
    domains = ["acme_anomalies", "acme_config", "acme_queues"]

    assert value_of("containers", "Rings inside a domain") == domains


def test_apps_may_not_import_the_inner_rings_a_vertical_domain_has() -> None:
    assert value_of("forbidden_modules", "Apps mount entry points") == [
        "acme_anomalies.types",
        "acme_anomalies.services",
    ]


def test_writes_the_settings_it_wrote_when_last_approved() -> None:
    lines = [
        f"{setting.named or '(every contract)'}: {setting.key} = {setting.value}"
        for setting in list_contract_settings(PACKAGES)
    ]

    assert "\n".join(lines) + "\n" == external_file("__snapshots__/list_contract_settings.txt")
