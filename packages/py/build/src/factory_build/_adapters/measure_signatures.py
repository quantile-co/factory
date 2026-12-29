import ast
import sys
from collections.abc import Set

from factory_build.types.typed_numbers import TypedNumbers

# What a plain model is made of. A type from any other library is an outer type.
_PLAIN_LIBRARIES = {"pydantic", "typing_extensions"}


def measure_signatures(path: str, text: str, ours: Set[str], adapter_methods_called: int = 0) -> TypedNumbers:
    """Counts the outer types in the signatures of the public functions of one file.

    Every function says its types (Ruff ANN), and imports are absolute, so the annotation and the
    import line are enough: where a name is imported from says what it is. `ours` names the repository's own
    packages, as code imports them: of those, only what is in an adapters folder is an outer type.

    How many adapter methods the file calls cannot be read from the syntax. Whoever knows it passes it in.
    """
    tree = ast.parse(text)
    outer = {name for name, module in _imports(tree).items() if _is_outer(module, ours)}
    numbers = TypedNumbers(path=path, adapter_methods_called=adapter_methods_called)
    for function in tree.body:
        if isinstance(function, (ast.FunctionDef, ast.AsyncFunctionDef)) and not function.name.startswith("_"):
            numbers.outer_types_returned += bool(_names(function.returns) & outer)
            arguments = [*function.args.posonlyargs, *function.args.args, *function.args.kwonlyargs]
            numbers.outer_types_accepted += len([each for each in arguments if _names(each.annotation) & outer])
    return numbers


def _imports(tree: ast.Module) -> dict[str, str]:
    """The module each imported name comes from."""
    found = {}
    for node in tree.body:
        if isinstance(node, ast.ImportFrom) and node.module:
            found.update({alias.asname or alias.name: node.module for alias in node.names})
        elif isinstance(node, ast.Import):
            found.update({(alias.asname or alias.name).split(".")[0]: alias.name for alias in node.names})
    return found


def _is_outer(module: str, ours: Set[str]) -> bool:
    parts = module.split(".")
    if parts[0] in ours:
        return "adapters" in parts or "_adapters" in parts
    return parts[0] not in sys.stdlib_module_names and parts[0] not in _PLAIN_LIBRARIES


def _names(annotation: ast.expr | None) -> set[str]:
    """Every name in an annotation: `Queue` and `Order` in `Queue[Order] | None`."""
    if annotation is None:
        return set()
    return {node.id for node in ast.walk(annotation) if isinstance(node, ast.Name)}
