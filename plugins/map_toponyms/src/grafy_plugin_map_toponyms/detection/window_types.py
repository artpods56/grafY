"""The detector's read window and its limits.

Splitting a scan plans around these numbers without running a detector, so they
stay out of `tiff_scan.py`.
"""

from dataclasses import dataclass

from grafy_core.contracts.ocr import TiffPage

READ_EDGE = 1000
READ_CONTEXT = 200
CORE_EDGE = READ_EDGE - 2 * READ_CONTEXT
MAX_READS = 1152


@dataclass(frozen=True, slots=True)
class Window:
    col: int
    row: int
    width: int
    height: int

    @property
    def right(self) -> int:
        return self.col + self.width

    @property
    def bottom(self) -> int:
        return self.row + self.height

    def with_context(self, page: TiffPage) -> Window:
        col = max(0, self.col - READ_CONTEXT)
        row = max(0, self.row - READ_CONTEXT)
        return Window(
            col,
            row,
            min(page.width, self.right + READ_CONTEXT) - col,
            min(page.height, self.bottom + READ_CONTEXT) - row,
        )

    def contains(self, x: float, y: float) -> bool:
        return self.col <= x < self.right and self.row <= y < self.bottom
