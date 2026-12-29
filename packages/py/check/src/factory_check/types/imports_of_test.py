from pydantic import BaseModel


class ImportsOfTest(BaseModel):
    """What one test file imports of our own code."""

    path: str  # packages/py/anomalies/tests/unit/services/test_detect_anomalies.py
    package: str  # acme_anomalies: the package the test belongs to
    kind: str  # unit, integration, system or e2e: the folder under tests
    imported: frozenset[str]  # the modules the file itself imports
    reached: frozenset[str]  # those, and everything they import in turn
