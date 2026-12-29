from typing import Literal

from pydantic import BaseModel

Tier = Literal["app", "vertical", "horizontal"]


class PythonPackage(BaseModel):
    """One Python package of the repository, as the tools need to know it."""

    module: str  # acme_anomalies
    folder: str  # packages/py/anomalies
    tier: Tier
    top_level_folders: frozenset[str]  # types, services, _adapters, ...
    fakes: str | None  # acme_anomalies._adapters.fakes
