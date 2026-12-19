"""Classify tests by their location, including package-local suites."""

import pytest


def pytest_collection_modifyitems(
    config: pytest.Config, items: list[pytest.Item]
) -> None:
    for item in items:
        parts = item.path.relative_to(config.rootpath).parts
        category = next(
            (part for part in parts if part in {"architecture", "integration", "e2e"}),
            "unit",
        )
        item.add_marker(getattr(pytest.mark, category))
