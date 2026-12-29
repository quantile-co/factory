from collections.abc import Mapping, Set

from factory_build.types.import_numbers import ImportNumbers


def measure_imports(
    imports: Mapping[str, Set[str]],
    paths: Mapping[str, str],
) -> list[ImportNumbers]:
    """Counts, for each of our files, who imports it and what it imports.

    `imports` says which modules each module imports. `paths` gives the file of each module that is
    ours; an imported module without a file is a third-party one.

    Instability is the number from the book Clean Architecture: dependencies / (dependents + dependencies).
    """
    dependents: dict[str, set[str]] = {module: set() for module in paths}
    for module, imported in imports.items():
        for other in imported:
            if module in paths and other in paths:
                dependents[other].add(module)

    numbers = []
    for module in sorted(paths):
        imported = imports.get(module, set())
        ours = len([other for other in imported if other in paths])
        coming_in = len(dependents[module])
        total = coming_in + ours
        numbers.append(
            ImportNumbers(
                path=paths[module],
                import_dependents=coming_in,
                import_dependencies=ours,
                import_instability=round(100 * ours / total) if total else 0,
                third_party_imports=len({other.split(".")[0] for other in imported if other not in paths}),
            )
        )
    return numbers
