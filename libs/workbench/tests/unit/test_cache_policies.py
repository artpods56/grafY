from grafy_workbench.image.plugin import IMAGES
from grafy_workbench.schema.plugin import SCHEMAS
from grafy_workbench.text.plugin import TEXT
from grafy_workbench.value.plugin import VALUE
from grafy_core.plugins import NodeCachePolicy

from grafy_testkit.scenarios.arithmetic import ARITHMETIC_TEST_PLUGIN


def test_builtin_node_cache_policy_inventory_is_fail_closed() -> None:
    policies = {
        registration.key: registration.cache_policy
        for registration in (
            *IMAGES.nodes,
            *VALUE.nodes,
            *TEXT.nodes,
            *SCHEMAS.nodes,
            *ARITHMETIC_TEST_PLUGIN.nodes,
        )
    }

    assert policies == {
        ("image.select_tiff_window", 1): NodeCachePolicy.EXACT,
        ("image.draw_regions", 1): NodeCachePolicy.NEVER,
        ("image.crop_regions", 1): NodeCachePolicy.NEVER,
        ("image.preprocess", 1): NodeCachePolicy.EXACT,
        ("value.integer", 1): NodeCachePolicy.EXACT,
        ("value.apply_correction", 1): NodeCachePolicy.EXACT,
        ("test.arithmetic.integer_sequence", 1): NodeCachePolicy.EXACT,
        ("test.arithmetic.add", 1): NodeCachePolicy.EXACT,
        ("test.arithmetic.subtract", 1): NodeCachePolicy.EXACT,
        ("test.arithmetic.multiply", 1): NodeCachePolicy.EXACT,
        ("test.arithmetic.sum", 1): NodeCachePolicy.EXACT,
        ("text.input", 1): NodeCachePolicy.EXACT,
        ("schema.builder", 1): NodeCachePolicy.EXACT,
        ("schema.import", 1): NodeCachePolicy.EXACT,
    }
