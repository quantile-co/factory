from factory_build.services.find_adapter_calls import is_defined_in_an_adapter


def test_a_method_of_our_adapter() -> None:
    assert is_defined_in_an_adapter("packages/py/shop/src/shop/_adapters/sql_orders.py:7:5:save")
    assert is_defined_in_an_adapter('"packages/py/queues/src/acme_queues/adapters/job_queue.py:12:5:add"')


def test_a_method_of_a_service_or_of_a_library() -> None:
    assert not is_defined_in_an_adapter("packages/py/shop/src/shop/services/price.py:3:1:price")
    assert not is_defined_in_an_adapter("/venv/lib/site-packages/requests/adapters/http.py:9:5:send")
    assert not is_defined_in_an_adapter("Can't find any expressions at position 16:5")
