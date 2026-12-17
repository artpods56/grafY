"""Where a conversion duplicates a field projection of its own source.

The web route list (`connectionRoutesForPorts`) drops a whole-artifact
conversion route when a field projection of the same source already delivers
that artifact type, so a person is never asked to pick between two routes
with one result. That rule can only change an existing wire where the
catalog declares both a conversion `S -> T` and an `S` field projecting to
`T`. This pins that the only such pair is `text.markdown@1` to
`scalar.text@1`, so the rule touches no other pair.
"""

from pathlib import Path

from grafy_api.catalog import CatalogSnapshot
from grafy_api.services.composition import build_workbench_components
from grafy_core.artifact_contracts import MARKDOWN, TEXT_VALUE
from grafy_core.canonical_conversions import CANONICAL_ARTIFACT_CONVERSIONS
from grafy_core.runtime.in_memory import InMemoryUnitOfWork


def test_markdown_to_text_is_the_only_conversion_matching_its_own_source_projection(
    tmp_path: Path,
) -> None:
    components = build_workbench_components(
        workspace=tmp_path, unit_of_work=InMemoryUnitOfWork()
    )
    snapshot = CatalogSnapshot.from_registry(components.plugin_registry)

    overlapping = [
        (spec.key, conversion.target.spec.key)
        for conversion in CANONICAL_ARTIFACT_CONVERSIONS
        for spec in snapshot.artifact_types
        if spec.key == conversion.source.spec.key
        and any(
            projection.target == conversion.target.spec.key
            for projection in spec.field_projections
        )
    ]

    assert overlapping == [(MARKDOWN.key, TEXT_VALUE.key)]
