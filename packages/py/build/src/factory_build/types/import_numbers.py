from pydantic import BaseModel


class ImportNumbers(BaseModel):
    """What the imports say about one file. The same columns as the TypeScript side writes."""

    path: str
    import_dependents: int
    import_dependencies: int
    # 0 means nothing it depends on can change it; 100 means nothing depends on it.
    import_instability: int
    third_party_imports: int
