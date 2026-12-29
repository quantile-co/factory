from pydantic import BaseModel


class SyntaxNumbers(BaseModel):
    """What the syntax tree of one file says. The same columns as the TypeScript side writes."""

    path: str
    abstract_types: int = 0  # classes that are a Protocol or an ABC
    concrete_types: int = 0  # every other class
    exported_names: int = 0  # names at the top of the file without a leading underscore
    environment_reads: int = 0  # os.environ, os.getenv
    clock_and_random_calls: int = 0  # datetime.now(), time.time(), uuid4(), random.*
    adapters_built: int = 0  # calling a class that was imported from an adapters folder
    interface_methods: int = 0  # methods of the Protocol or ABC with the most methods
    pass_through_functions: int = 0  # functions whose whole body is one call that hands on exactly their own arguments
    magic_numbers: int = 0  # numbers without a name; not 0, 1, -1, 2, and not NAME = 5 at the top of the file
