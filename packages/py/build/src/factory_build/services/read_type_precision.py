# A line of the report: Name, Anys, Exprs, Coverage.
_CELLS = 4


def read_type_precision(report: str) -> dict[str, int]:
    """Reads mypy's any-exprs report: for each module, the share of expressions with a real type.

    100 means no expression in the module is `Any`. A module mypy did not list has no number.
    """
    precision = {}
    for line in report.splitlines():
        cells = line.split()
        if len(cells) == _CELLS and cells[-1].endswith("%") and cells[0] != "Total":
            precision[cells[0]] = round(float(cells[-1].removesuffix("%")))
    return precision
