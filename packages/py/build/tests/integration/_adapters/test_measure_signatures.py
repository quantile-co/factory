from factory_build._adapters.measure_signatures import measure_signatures

OURS = {"acme_shop"}
HEAD = (
    "from decimal import Decimal\n"
    "from bullmq import Queue\n"
    "from pydantic import BaseModel\n"
    "from acme_shop._adapters.sql_orders import SqlOrders\n"
    "from acme_shop.types.order import Order\n"
)


def test_finds_nothing_in_a_function_of_plain_models() -> None:
    numbers = measure_signatures(
        "a.py", HEAD + "def price(order: Order, rate: Decimal) -> BaseModel | None: ...\n", OURS
    )
    assert (numbers.outer_types_returned, numbers.outer_types_accepted) == (0, 0)


def test_counts_a_library_type_and_an_adapter_in_a_signature() -> None:
    numbers = measure_signatures(
        "a.py", HEAD + "async def load(orders: SqlOrders, id: str) -> Queue[Order]: ...\n", OURS
    )
    assert (numbers.outer_types_returned, numbers.outer_types_accepted) == (1, 1)


def test_leaves_out_a_private_function() -> None:
    numbers = measure_signatures("a.py", HEAD + "def _load(orders: SqlOrders) -> Queue: ...\n", OURS)
    assert numbers.outer_types_accepted == 0


def test_a_package_of_another_repository_is_a_library() -> None:
    text = "from other_shop.types.order import Order\ndef price(order: Order) -> None: ...\n"
    assert measure_signatures("a.py", text, OURS).outer_types_accepted == 1
