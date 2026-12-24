"""What an extraction asks of its extractor. Registers no operator.

The page-sequence and single-item operators both import from here, so editing one
never invalidates the other's results.
"""

import re
from collections.abc import Mapping
from typing import Final

from grafy_core.contracts.extract import StructuredExtractorFeature
from grafy_core.nodes import UserFacingNodeError

DEFAULT_SCHEMA_NAME: Final = "structured_extraction"
_SCHEMA_NAME_PATTERN: Final = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")
_FEATURE_ORDER: Final = (
    StructuredExtractorFeature.TEXT,
    StructuredExtractorFeature.IMAGE,
    StructuredExtractorFeature.PDF,
    StructuredExtractorFeature.MULTIMODAL,
)
_FEATURE_MESSAGE: Final = {
    StructuredExtractorFeature.TEXT: "The connected extractor does not support text.",
    StructuredExtractorFeature.IMAGE: (
        "The connected extractor does not support images."
    ),
    StructuredExtractorFeature.PDF: (
        "The connected extractor does not support PDF documents."
    ),
    StructuredExtractorFeature.MULTIMODAL: (
        "The connected extractor does not support multimodal input."
    ),
}


def require_features(
    available: frozenset[StructuredExtractorFeature],
    required: frozenset[StructuredExtractorFeature],
) -> None:
    missing = [
        feature
        for feature in _FEATURE_ORDER
        if feature in required and feature not in available
    ]
    if missing:
        raise UserFacingNodeError(
            " ".join(_FEATURE_MESSAGE[feature] for feature in missing)
        )


def schema_name_from_definition(schema_def: Mapping[str, object]) -> str:
    title = schema_def.get("title")
    if isinstance(title, str) and _SCHEMA_NAME_PATTERN.fullmatch(title):
        return title
    return DEFAULT_SCHEMA_NAME
