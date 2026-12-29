import ast

from factory_build.types.syntax_numbers import SyntaxNumbers

_ABSTRACT_BASES = {"Protocol", "ABC"}
_PLAIN_NUMBERS = {0, 1, 2}
_CLOCK_AND_RANDOM = {
    "datetime.now",
    "datetime.utcnow",
    "datetime.today",
    "date.today",
    "time.time",
    "time.monotonic",
    "uuid.uuid4",
    "uuid.uuid1",
    "uuid4",
    "uuid1",
}


def measure_syntax(path: str, text: str) -> SyntaxNumbers:
    """Counts what one file declares, shares, reads and builds. Nothing is run.

    This is an adapter because it reads the code with `ast`, as the TypeScript side does with its compiler.
    """
    tree = ast.parse(text)
    numbers = SyntaxNumbers(path=path)
    numbers.exported_names = len({name for node in tree.body for name in _names(node) if not name.startswith("_")})
    named = {id(number) for statement in tree.body for number in _named_numbers(statement)}
    numbers.magic_numbers = len([node for node in ast.walk(tree) if _is_magic(node) and id(node) not in named])
    adapters = _adapter_names(tree)
    for node in ast.walk(tree):
        if isinstance(node, ast.ClassDef):
            _count_class(numbers, node)
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            numbers.pass_through_functions += _is_pass_through(node)
        elif isinstance(node, ast.Attribute) and _dotted(node) == "os.environ":
            numbers.environment_reads += 1
        elif isinstance(node, ast.Call):
            _count_call(numbers, _dotted(node.func), adapters)
    return numbers


def _adapter_names(tree: ast.Module) -> set[str]:
    """The names the file imports from an adapters folder, as the file calls them."""
    return {
        alias.asname or alias.name
        for node in ast.walk(tree)
        if isinstance(node, ast.ImportFrom) and {"adapters", "_adapters"} & set((node.module or "").split("."))
        for alias in node.names
    }


def _count_class(numbers: SyntaxNumbers, node: ast.ClassDef) -> None:
    abstract = any(_dotted(base).split(".")[-1] in _ABSTRACT_BASES for base in node.bases)
    numbers.abstract_types += abstract
    numbers.concrete_types += not abstract
    if abstract:
        numbers.interface_methods = max(numbers.interface_methods, len(_functions(node.body)))


def _count_call(numbers: SyntaxNumbers, called: str, adapters: set[str]) -> None:
    numbers.environment_reads += called == "os.getenv"
    numbers.clock_and_random_calls += called in _CLOCK_AND_RANDOM or called.startswith("random.")
    # A class is built; a function from an adapters folder is only called.
    numbers.adapters_built += called in adapters and called[:1].isupper()


def _functions(body: list[ast.stmt]) -> list[ast.FunctionDef | ast.AsyncFunctionDef]:
    return [statement for statement in body if isinstance(statement, (ast.FunctionDef, ast.AsyncFunctionDef))]


def _is_pass_through(function: ast.FunctionDef | ast.AsyncFunctionDef) -> bool:
    """The whole body, after a docstring, is one call that hands on exactly the function's own arguments."""
    body = [statement for statement in function.body if not _is_docstring(statement)]
    if len(body) != 1 or not isinstance(body[0], (ast.Return, ast.Expr)):
        return False
    value = body[0].value
    call = value.value if isinstance(value, ast.Await) else value
    own = sorted(argument.arg for argument in function.args.args if argument.arg not in {"self", "cls"})
    if not isinstance(call, ast.Call) or not own:
        return False
    handed_on = [*call.args, *(keyword.value for keyword in call.keywords)]
    return sorted(_dotted(argument) for argument in handed_on) == own


def _is_docstring(statement: ast.stmt) -> bool:
    value = statement.value if isinstance(statement, ast.Expr) else None
    return isinstance(value, ast.Constant) and isinstance(value.value, str)


def _is_magic(node: ast.AST) -> bool:
    if not isinstance(node, ast.Constant) or isinstance(node.value, bool):
        return False
    return isinstance(node.value, (int, float)) and node.value not in _PLAIN_NUMBERS


def _named_numbers(statement: ast.stmt) -> list[ast.expr]:
    """The number in `NAME = 5` or `NAME = -5` at the top of a file."""
    if not isinstance(statement, (ast.Assign, ast.AnnAssign)) or statement.value is None:
        return []
    value = statement.value.operand if isinstance(statement.value, ast.UnaryOp) else statement.value
    return [value] if all(name.isupper() for name in _names(statement)) else []


def _names(node: ast.stmt) -> list[str]:
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
        return [node.name]
    if isinstance(node, ast.Assign):
        return [target.id for target in node.targets if isinstance(target, ast.Name)]
    if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
        return [node.target.id]
    return []


def _dotted(node: ast.expr) -> str:
    """`a.b.c` for a name or an attribute of one, and nothing for anything else."""
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        inner = _dotted(node.value)
        return f"{inner}.{node.attr}" if inner else ""
    return ""
