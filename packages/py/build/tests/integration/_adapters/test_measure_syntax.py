from factory_build._adapters.measure_syntax import measure_syntax

EXPECTED_MAGIC_NUMBERS = 2


def test_counts_protocols_apart_from_other_classes() -> None:
    numbers = measure_syntax("a.py", "class Port(Protocol): ...\nclass Base(abc.ABC): ...\nclass Real: ...\n")
    assert (numbers.abstract_types, numbers.concrete_types) == (2, 1)


def test_counts_the_names_a_file_shares() -> None:
    text = "LIMIT = 3\ncount: int = 0\n_hidden = 1\ndef run(): ...\ndef _helper(): ...\nclass Job: ...\n"
    assert measure_syntax("a.py", text).exported_names == 4


def test_counts_reads_of_the_environment() -> None:
    text = "import os\nurl = os.environ['URL']\nother = os.getenv('OTHER')\n"
    assert measure_syntax("a.py", text).environment_reads == 2


def test_counts_asking_for_the_time_or_for_chance() -> None:
    text = "now = datetime.now()\nstart = time.time()\nkey = uuid.uuid4()\npick = random.choice(items)\n"
    assert measure_syntax("a.py", text).clock_and_random_calls == 4


def test_counts_an_adapter_being_built_and_not_a_function_from_adapters() -> None:
    text = (
        "from shop._adapters.sql_orders import SqlOrders\n"
        "from shop.adapters.start_worker import start_worker\n"
        "orders = SqlOrders(url)\nstart_worker(job)\nother = dict()\n"
    )
    assert measure_syntax("a.py", text).adapters_built == 1


def test_says_nothing_about_a_comment_or_a_string() -> None:
    assert measure_syntax("a.py", "# os.environ\ntext = 'time.time()'\n").clock_and_random_calls == 0


def test_counts_a_number_without_a_name_and_not_a_named_or_a_plain_one() -> None:
    text = "LIMIT = 50\nMINUS = -7\nwait(3000)\nretry(0, 1, 2)\nhalf = total / 2 + 17\nflag = True\n"
    assert measure_syntax("a.py", text).magic_numbers == EXPECTED_MAGIC_NUMBERS


def test_gives_the_methods_of_the_largest_protocol() -> None:
    small = "class Small(Protocol):\n    def find(self): ...\n"
    text = small + "class Large(Protocol):\n    def a(self): ...\n    async def b(self): ...\n"
    assert measure_syntax("a.py", text).interface_methods == len(["a", "b"])


def test_counts_a_function_that_only_hands_its_arguments_on() -> None:
    text = (
        'def passes(order, name):\n    """Says why."""\n    return inner(name, order=order)\n'
        "async def also_passes(self, order):\n    return await self.store.find(order)\n"
        "def adds(order):\n    return inner(order, True)\n"
        "def decides(order):\n    if not order:\n        raise ValueError\n    return inner(order)\n"
    )
    assert measure_syntax("a.py", text).pass_through_functions == len(["passes", "also_passes"])
