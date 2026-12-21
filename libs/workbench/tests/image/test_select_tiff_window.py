from unittest.mock import AsyncMock
from uuid import UUID

import pytest

from grafy_core.artifacts.documents import TiffFile
from grafy_core.contracts.files import TIFF_FILE
from grafy_core.contracts.ocr import TiffPage
from grafy_core.nodes.context import NodeExecutionContext, UserFacingNodeError
from grafy_core.nodes.ports import Ref
from grafy_core.raster.transforms import VIRTUAL_RASTER, VirtualRaster
from grafy_core.raster.windows import TIFF_WINDOW, TiffPixelWindow, TiffWindow
from grafy_workbench.image.select_tiff_window import (
    SelectTiffWindowConfig,
    SelectTiffWindowInput,
    SelectTiffWindowNode,
)

WINDOW_REF = Ref[TiffWindow].from_key(artifact_id=UUID(int=7), key=TIFF_WINDOW.key)
SOURCE = Ref[TiffFile].from_key(artifact_id=UUID(int=1), key=TIFF_FILE.key)
RASTER = Ref[VirtualRaster].from_key(artifact_id=UUID(int=2), key=VIRTUAL_RASTER.key)


async def _unused(*, col: int, row: int, width: int, height: int) -> bytes:
    raise AssertionError("Selection must not read pixels")


async def _open(workspace_id: UUID, artifact_id: UUID, *, page: int) -> TiffPage:
    assert workspace_id == UUID(int=3)
    return TiffPage(
        24000,
        12000,
        _unused,
        "a" * 64,
        page,
        source_ref=SOURCE.plain() if artifact_id == RASTER.artifact_id else None,
    )


async def test_whole_page_ignores_hidden_coordinates() -> None:
    context = NodeExecutionContext(workspace_id=UUID(int=3), node_id="select")
    config = SelectTiffWindowConfig(page=2, col=9, width=1)

    output = await SelectTiffWindowNode(_open).run(
        context, config, SelectTiffWindowInput(tiff=SOURCE)
    )

    assert output.window.source == SOURCE
    assert output.window.raster is None
    assert output.window.window == TiffPixelWindow(
        page=2, col=0, row=0, width=24000, height=12000
    )


async def test_selected_area_keeps_virtual_and_physical_refs() -> None:
    context = NodeExecutionContext(workspace_id=UUID(int=3), node_id="select")
    config = SelectTiffWindowConfig(
        scope="Selected area", page=1, col=23990, row=11990, width=10, height=10
    )

    output = await SelectTiffWindowNode(_open).run(
        context, config, SelectTiffWindowInput(tiff=RASTER)
    )

    assert output.window.source == SOURCE
    assert output.window.raster == RASTER
    assert output.window.window == TiffPixelWindow(
        page=1, col=23990, row=11990, width=10, height=10
    )


async def test_missing_raster_root_is_reported() -> None:
    context = NodeExecutionContext(workspace_id=UUID(int=3), node_id="select")
    unknown = RASTER.model_copy(update={"artifact_id": UUID(int=9)})

    with pytest.raises(UserFacingNodeError, match="source TIFF"):
        await SelectTiffWindowNode(_open).run(
            context, SelectTiffWindowConfig(), SelectTiffWindowInput(tiff=unknown)
        )


async def test_selected_area_cannot_extend_past_the_page() -> None:
    context = NodeExecutionContext(workspace_id=UUID(int=3), node_id="select")
    config = SelectTiffWindowConfig(scope="Selected area", row=11999, height=2)

    with pytest.raises(UserFacingNodeError, match="beyond"):
        await SelectTiffWindowNode(_open).run(
            context, config, SelectTiffWindowInput(tiff=SOURCE)
        )


PARENT = TiffWindow(
    source=SOURCE,
    raster=RASTER,
    window=TiffPixelWindow(page=4, col=100, row=200, width=300, height=400),
)


@pytest.mark.parametrize("raster", [None, RASTER])
async def test_subselection_keeps_parent_page_and_full_page_coordinates(
    raster: Ref[VirtualRaster] | None,
) -> None:
    parent = PARENT.model_copy(update={"raster": raster})
    context = NodeExecutionContext(workspace_id=UUID(int=3))
    resolve = AsyncMock(return_value=parent)
    open_page = AsyncMock(wraps=_open)
    config = SelectTiffWindowConfig(
        scope="Selected area", col=150, row=230, width=250, height=370
    )

    result = await SelectTiffWindowNode(open_page, resolve).run(
        context, config, SelectTiffWindowInput(tiff=WINDOW_REF)
    )

    resolve.assert_awaited_once_with(WINDOW_REF, context.workspace_id)
    open_page.assert_awaited_once_with(
        context.workspace_id, (raster or SOURCE).artifact_id, page=4
    )
    assert result.window == TiffWindow(
        source=SOURCE,
        raster=raster,
        window=TiffPixelWindow(page=4, col=150, row=230, width=250, height=370),
    )


async def test_whole_input_preserves_parent_rectangle() -> None:
    context = NodeExecutionContext(workspace_id=UUID(int=3))
    node = SelectTiffWindowNode(_open, AsyncMock(return_value=PARENT))

    result = await node.run(
        context, SelectTiffWindowConfig(page=7), SelectTiffWindowInput(tiff=WINDOW_REF)
    )

    assert result.window == PARENT


@pytest.mark.parametrize(
    ("col", "row"), [(99, 200), (100, 199), (101, 200), (100, 201)]
)
async def test_subselection_cannot_cross_parent_boundary(col: int, row: int) -> None:
    context = NodeExecutionContext(workspace_id=UUID(int=3))
    node = SelectTiffWindowNode(_open, AsyncMock(return_value=PARENT))
    config = SelectTiffWindowConfig(
        scope="Selected area", col=col, row=row, width=300, height=400
    )

    with pytest.raises(UserFacingNodeError, match="input TIFF window"):
        await node.run(context, config, SelectTiffWindowInput(tiff=WINDOW_REF))


@pytest.mark.parametrize(
    ("value", "reason"),
    [
        (SOURCE, "not a TIFF window"),
        (
            PARENT.model_copy(
                update={
                    "source": SOURCE.model_copy(update={"artifact_id": UUID(int=9)})
                }
            ),
            "does not match",
        ),
    ],
)
async def test_invalid_parent_is_rejected(value: object, reason: str) -> None:
    context = NodeExecutionContext(workspace_id=UUID(int=3))
    node = SelectTiffWindowNode(_open, AsyncMock(return_value=value))

    with pytest.raises(UserFacingNodeError, match=reason):
        await node.run(
            context, SelectTiffWindowConfig(), SelectTiffWindowInput(tiff=WINDOW_REF)
        )
