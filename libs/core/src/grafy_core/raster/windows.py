"""A native pixel rectangle on a stored TIFF, optionally viewed through a raster."""

from pydantic import BaseModel, ConfigDict, Field, StrictInt


class TiffPixelWindow(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    page: StrictInt = Field(ge=0)
    col: StrictInt = Field(ge=0)
    row: StrictInt = Field(ge=0)
    width: StrictInt = Field(gt=0)
    height: StrictInt = Field(gt=0)
