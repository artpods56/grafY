import { it, expect, vi } from "vitest";
import { nodeSpecFixture } from "../test-fixtures";
import { createWorkflowNodeData } from "../authoring/types";
import { legacyTiffSelectionFor } from "./legacy-tiff-selection";
it.each([
  ["ocr.detect_tiff_text", 1, true],
  ["ocr.split_tiff_windows", 1, true],
  ["ocr.detect_tiff_text", 2, false],
  ["ocr.split_tiff_windows", 2, false],
  ["ocr.detect_tiff_text_in_windows", 1, false],
  ["other.crop", 1, false],
] as const)(
  "limits reverse editing to legacy steps, %s@%i",
  (operator_id, operator_version, allowed) => {
    const data = createWorkflowNodeData(
      nodeSpecFixture({ operator_id, operator_version }),
    );
    data.config = { page: 0, col: 1, row: 2, width: 20, height: 30 };
    const patch = vi.fn();

    const selection = legacyTiffSelectionFor(
      { id: "target", data, position: { x: 0, y: 0 } },
      patch,
    );
    selection?.onChange?.({ ...selection.window, col: 5 });

    expect(!!selection).toBe(allowed);
    expect(patch).toHaveBeenCalledTimes(allowed ? 1 : 0);
  },
);
