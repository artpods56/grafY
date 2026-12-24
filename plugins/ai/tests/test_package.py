import tomllib
from pathlib import Path


def test_ai_package_metadata_has_no_ambient_plugin_entry_point() -> None:
    project = Path(__file__).parents[1]

    metadata = tomllib.loads((project / "pyproject.toml").read_text())

    assert metadata["project"]["name"] == "grafy-plugin-ai"
    assert "entry-points" not in metadata["project"]
