from factory_build.services.measure_imports import measure_imports

PATHS = {"shop.types": "shop/types.py", "shop.services": "shop/services.py", "shop.jobs": "shop/jobs.py"}
IMPORTS = {
    "shop.types": {"pydantic"},
    "shop.services": {"shop.types"},
    "shop.jobs": {"shop.services", "shop.types", "bullmq", "bullmq.queue"},
}


def test_counts_who_imports_a_file_and_what_it_imports() -> None:
    types, services, jobs = sorted(measure_imports(IMPORTS, PATHS), key=lambda each: each.import_instability)
    assert (types.path, types.import_dependents, types.import_dependencies) == ("shop/types.py", 2, 0)
    assert (services.import_dependents, services.import_dependencies) == (1, 1)
    assert (jobs.import_dependents, jobs.import_dependencies) == (0, 2)


def test_instability_goes_from_stable_to_unstable() -> None:
    by_path = {each.path: each.import_instability for each in measure_imports(IMPORTS, PATHS)}
    assert by_path == {"shop/types.py": 0, "shop/services.py": 50, "shop/jobs.py": 100}


def test_a_third_party_library_is_counted_once() -> None:
    by_path = {each.path: each.third_party_imports for each in measure_imports(IMPORTS, PATHS)}
    assert by_path == {"shop/types.py": 1, "shop/services.py": 0, "shop/jobs.py": 1}
