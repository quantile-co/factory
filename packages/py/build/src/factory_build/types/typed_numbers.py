from pydantic import BaseModel


class TypedNumbers(BaseModel):
    """What the types in one file say. The same columns as the TypeScript side writes."""

    path: str
    outer_types_returned: int = 0  # types from an adapter or a library that a public function returns
    outer_types_accepted: int = 0  # the same, for its arguments
    adapter_methods_called: int = 0  # calls of a method that is defined in an adapters folder
