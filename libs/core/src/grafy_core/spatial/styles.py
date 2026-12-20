"""Vector, categorized-point, and raster display styles for map layers."""

from typing import Annotated, Literal, Self

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictFloat,
    StrictInt,
    StrictStr,
    field_validator,
    model_validator,
)

from grafy_core.nodes.config_ui import field_ui

HexColor = Annotated[StrictStr, Field(pattern=r"^#[0-9a-fA-F]{6}$")]


RasterResampling = Literal["linear", "nearest"]


class GeoFillStyle(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool = Field(default=True, json_schema_extra=field_ui(widget="switch"))
    color: HexColor = Field(
        default="#2563eb", json_schema_extra=field_ui(widget="color")
    )
    opacity: float = Field(
        default=0.45, ge=0.0, le=1.0, json_schema_extra=field_ui(widget="slider")
    )


class GeoLineStyle(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool = Field(default=True, json_schema_extra=field_ui(widget="switch"))
    color: HexColor = Field(
        default="#1d4ed8", json_schema_extra=field_ui(widget="color")
    )
    opacity: float = Field(
        default=1.0, ge=0.0, le=1.0, json_schema_extra=field_ui(widget="slider")
    )
    width: float = Field(default=1.5, ge=0.0, le=64.0)


class GeoPointStyle(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool = Field(default=True, json_schema_extra=field_ui(widget="switch"))
    color: HexColor = Field(
        default="#dc2626", json_schema_extra=field_ui(widget="color")
    )
    opacity: float = Field(
        default=1.0, ge=0.0, le=1.0, json_schema_extra=field_ui(widget="slider")
    )
    radius: float = Field(default=5.0, ge=0.0, le=128.0)
    stroke_color: HexColor = Field(
        default="#ffffff", json_schema_extra=field_ui(widget="color")
    )
    stroke_width: float = Field(default=1.0, ge=0.0, le=32.0)


type GeoCategoryValue = StrictStr | StrictInt | StrictFloat | StrictBool


class GeoPointCategory(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: StrictStr = Field(
        min_length=1,
        max_length=64,
        pattern=r"^[A-Za-z][A-Za-z0-9_-]*$",
        json_schema_extra=field_ui(auto_id=True),
    )
    title: StrictStr = Field(min_length=1, max_length=1_024, examples=["Category 1"])
    values: list[GeoCategoryValue] = Field(min_length=1, max_length=128, examples=[[1]])
    point: GeoPointStyle = Field(default_factory=GeoPointStyle)
    min_zoom: StrictInt = Field(default=0, ge=0, le=24)
    max_zoom: StrictInt = Field(default=22, ge=0, le=24)

    @field_validator("id", "title")
    @classmethod
    def validate_non_whitespace(cls, value: str) -> str:
        if value != value.strip():
            raise ValueError("values must not have surrounding whitespace")
        return value

    @model_validator(mode="after")
    def validate_category(self) -> Self:
        if self.min_zoom > self.max_zoom:
            raise ValueError("min_zoom must not exceed max_zoom")
        typed_values = [(type(value), value) for value in self.values]
        if len(typed_values) != len(set(typed_values)):
            raise ValueError("category values must be unique")
        return self


class GeoLabelStyle(BaseModel):
    model_config = ConfigDict(extra="forbid")

    property: StrictStr = Field(min_length=1, max_length=1_024, examples=["name"])
    color: HexColor = Field(
        default="#111827", json_schema_extra=field_ui(widget="color")
    )
    size: float = Field(default=12.0, ge=6.0, le=72.0)
    halo_color: HexColor = Field(
        default="#ffffff", json_schema_extra=field_ui(widget="color")
    )
    halo_width: float = Field(default=1.0, ge=0.0, le=16.0)

    @field_validator("property")
    @classmethod
    def validate_property(cls, value: str) -> str:
        if value != value.strip():
            raise ValueError("label property must not have surrounding whitespace")
        return value


class GeoVectorStyle(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["vector"] = "vector"
    fill: GeoFillStyle = Field(default_factory=GeoFillStyle)
    line: GeoLineStyle = Field(default_factory=GeoLineStyle)
    outline: GeoLineStyle = Field(default_factory=GeoLineStyle)
    point: GeoPointStyle = Field(default_factory=GeoPointStyle)
    label: GeoLabelStyle | None = None


class GeoCategorizedPointStyle(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["categorized_points"] = "categorized_points"
    category_property: StrictStr = Field(
        min_length=1, max_length=1_024, examples=["type"]
    )
    categories: list[GeoPointCategory] = Field(min_length=1, max_length=128)
    label: GeoLabelStyle | None = None

    @field_validator("category_property")
    @classmethod
    def validate_category_property(cls, value: str) -> str:
        if value != value.strip():
            raise ValueError("category property must not have surrounding whitespace")
        return value

    @model_validator(mode="after")
    def validate_categories(self) -> Self:
        category_ids = [category.id for category in self.categories]
        if len(category_ids) != len(set(category_ids)):
            raise ValueError("category ids must be unique")
        observed_values: set[tuple[type[object], object]] = set()
        for category in self.categories:
            for value in category.values:
                key = (type(value), value)
                if key in observed_values:
                    raise ValueError(
                        "category values must not appear in multiple categories"
                    )
                observed_values.add(key)
        return self


GeoFeatureStyle = Annotated[
    GeoVectorStyle | GeoCategorizedPointStyle,
    Field(discriminator="kind"),
]


class GeoRasterStyle(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["raster"] = "raster"
    opacity: float = Field(
        default=1.0, ge=0.0, le=1.0, json_schema_extra=field_ui(widget="slider")
    )
    brightness_min: float = Field(
        default=0.0, ge=0.0, le=1.0, json_schema_extra=field_ui(widget="slider")
    )
    brightness_max: float = Field(
        default=1.0, ge=0.0, le=1.0, json_schema_extra=field_ui(widget="slider")
    )
    contrast: float = Field(
        default=0.0, ge=-1.0, le=1.0, json_schema_extra=field_ui(widget="slider")
    )
    saturation: float = Field(
        default=0.0, ge=-1.0, le=1.0, json_schema_extra=field_ui(widget="slider")
    )
    hue: float = Field(
        default=0.0, ge=0.0, le=359.0, json_schema_extra=field_ui(widget="slider")
    )
    resampling: RasterResampling = Field(
        default="linear",
        json_schema_extra=field_ui(
            widget="segmented", enum_labels={"linear": "Smooth", "nearest": "Crisp"}
        ),
    )

    @model_validator(mode="after")
    def validate_brightness_range(self) -> Self:
        if self.brightness_min > self.brightness_max:
            raise ValueError("brightness_min must not exceed brightness_max")
        return self


GeoLayerStyle = Annotated[
    GeoVectorStyle | GeoCategorizedPointStyle | GeoRasterStyle,
    Field(discriminator="kind"),
]
