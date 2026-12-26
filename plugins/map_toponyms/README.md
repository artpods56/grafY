# Historical Map Toponyms

This experimental family detects text on historical TIFF maps, prepares label
crops, recognizes Cyrillic text, and collects and georeferences place names.
It also provides Cyrillic transliteration, table matching, and Visual Jev filtering.

The detection and recognition nodes accept the builtin OCR service contracts.
Connect a text detector and a crop text reader to run those steps.

In **Detect text → Automatic**, advanced **Window size** sets the detector's
source edge (256–2048 px, default 1000). **Context margin** adds context
inside that edge on each side (default 200 px, less than half the edge).
The page-aligned grid advances by the edge minus twice the margin. A zero
margin keeps edge repair enabled. **Single crop** still takes at most
1,000,000 pixels. Detector inference resolution is independent of these settings.

Large windows may exceed a provider's PNG limit. For MapText, reduce the
edge or enable only **Convert to grayscale** under **Preprocess image → Custom**
on the detector branch. Disable **Normalize local background** and **Contrast
stretch** for grayscale alone. **Split TIFF into windows** partitions larger jobs on the
default 600 px grid. If a custom step exceeds 1152 reads per job, reduce the
split dimensions or the context margin.

OCR crops preserve letter shapes by default. Enable **Straighten curved labels**
in the recognizer’s advanced settings to try strip rectification for line OCR.
It uses a validated reading axis when available and estimates one for curved
outlines otherwise. Unsafe output sizes fall back to a masked, rotated crop.
A region belongs to the half-open detection window containing the center of
its axis-aligned bounds. The editor uses the same rule for replacements.

Run `uv run pytest -c pytest.ini plugins/map_toponyms/tests` from the repository root to
check the family.

## Where things are

Paths are relative to `src/grafy_plugin_map_toponyms/`.

| Module | Operators |
| --- | --- |
| `detection/` | `ocr.split_tiff_windows`, `ocr.detect_tiff_text` |
| `regions/` | `ocr.filter_tiff_jev` |
| `region_postprocess/` | `ocr.postprocess_tiff_regions` |
| `recognition/` | `ocr.recognize_tiff_text`, `ocr.filter_tiff_readings` |
| `places/` | `ocr.places_table`, `ocr.collect_map_places`, `ocr.georeference_places`, `table.match_places` |
| `evaluation/` | `eval.tiff_regions`, `eval.tiff_ocr`, `eval.scorer.obb_iou`, `eval.scorer.cyrillic_place` |
| `transliteration.py` | `table.transliterate_cyrillic`, `text.transliterate_cyrillic` |

`contracts.py` holds the region and reading types, and `declaration.py` the `Plugin` that
owns them. `plugin.py` lists the operator modules. See
[node family development](../../docs/design/plugin-development.md) for the rules.

## Evaluating against a reference

The reference of `eval.tiff_regions@1` and `eval.tiff_ocr@1` can be either detected regions
(`ocr.tiff_text_regions@1`) or recognized text (`ocr.tiff_recognized_text@1`). To make one,
correct a detection in the TIFF region editor. For `eval.tiff_ocr`, type the text of each
region there too: a region set where no region has text fails the run.
