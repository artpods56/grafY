"""The output both place-table operators return. Registers no operator."""

from grafy_core.artifacts import NodeOutput
from grafy_core.contracts.table import Table
from pydantic import Field


class PlacesTableOutput(NodeOutput):
    places: Table = Field(title="Places")
