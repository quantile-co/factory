from factory_build.services.read_type_precision import read_type_precision

# One string for each line: the lines of mypy's report start with spaces that are not indentation.
REPORT = "\n".join(
    (
        "                    Name   Anys   Exprs   Coverage",
        "---------------------------------------------------",
        "        shop.types.order      0      17    100.00%",
        "   shop.adapters.sql_orders      9      33     72.73%",
        "---------------------------------------------------",
        "                   Total      9      50     82.00%",
    )
)


def test_reads_the_share_of_typed_expressions_of_each_module() -> None:
    assert read_type_precision(REPORT) == {"shop.types.order": 100, "shop.adapters.sql_orders": 73}


def test_leaves_out_the_heading_and_the_total() -> None:
    assert set(read_type_precision(REPORT)) == {"shop.types.order", "shop.adapters.sql_orders"}
