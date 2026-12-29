def is_defined_in_an_adapter(definition: str) -> bool:
    """Reads one answer of `dmypy inspect --show definition`: path:line:column:name, in quotes or not.

    True when the path goes through an adapters folder of ours.
    """
    path = definition.strip().strip('"').split(":")[0]
    parts = path.split("/")
    return "site-packages" not in parts and ("adapters" in parts or "_adapters" in parts)
