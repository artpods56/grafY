import type { TimedStep } from "@/features/workbench/shell/panels/runs/run-swimlane-model";

/** The operator family, which picks the icon as on the canvas. */
export type StepFamily = "image" | "ocr" | "gis" | "llm" | "table";

export interface FixtureStep {
  readonly id: string;
  readonly title: string;
  readonly shortTitle: string;
  readonly family: StepFamily;
  /** What it hands on: the colour of its port and pipes, two strands for a list. */
  readonly output: { readonly typeId: string; readonly list: boolean };
  readonly needs: readonly string[];
  readonly start: number;
  readonly end: number;
  readonly expectedMs: number;
  /** A mapped step's item count. */
  readonly pages?: number;
}

/** What really happens; the panel only learns it as the clock passes. */
export const STEPS: readonly FixtureStep[] = [
  {
    id: "load",
    title: "Load scans",
    shortTitle: "Scans",
    family: "image",
    output: { typeId: "image.raster", list: true },
    needs: [],
    start: 0,
    end: 4_200,
    expectedMs: 4_000,
  },
  {
    id: "read",
    title: "Read pages",
    shortTitle: "Pages",
    family: "ocr",
    output: { typeId: "ocr.document_result", list: true },
    needs: ["load"],
    start: 4_300,
    end: 17_400,
    expectedMs: 12_000,
    pages: 200,
  },
  {
    id: "labels",
    title: "Detect map labels",
    shortTitle: "Map labels",
    family: "gis",
    output: { typeId: "geo.feature_collection", list: false },
    needs: ["load"],
    start: 5_200,
    end: 11_600,
    expectedMs: 7_000,
  },
  {
    id: "legend",
    title: "Read legend",
    shortTitle: "Legend",
    family: "ocr",
    output: { typeId: "text.markdown", list: false },
    needs: ["labels"],
    start: 11_700,
    end: 16_200,
    expectedMs: 4_500,
  },
  {
    id: "places",
    title: "Extract places",
    shortTitle: "Places",
    family: "llm",
    output: { typeId: "extraction.record_result", list: true },
    needs: ["read"],
    start: 17_500,
    end: 24_000,
    expectedMs: 6_500,
  },
  {
    id: "match",
    title: "Match to gazetteer",
    shortTitle: "Match",
    family: "gis",
    output: { typeId: "table.data", list: false },
    needs: ["places", "legend"],
    start: 24_100,
    end: 30_000,
    expectedMs: 6_000,
  },
  {
    id: "export",
    title: "Export table",
    shortTitle: "Export",
    family: "table",
    output: { typeId: "tabular.csv_bundle", list: false },
    needs: ["match"],
    start: 30_100,
    end: 34_000,
    expectedMs: 4_000,
  },
];

export type Scenario = "live" | "first" | "failed" | "finished";

const FAILED_STEP = "places";
const FAILED_AT = 20_800;

export function runEnd(scenario: Scenario): number {
  return scenario === "failed" ? FAILED_AT : 34_000;
}

/** What the API would report at `now`. */
export function stepsAt(scenario: Scenario, now: number): TimedStep[] {
  return STEPS.map((step) => {
    const failed = scenario === "failed" && step.id === FAILED_STEP;
    const end = failed ? FAILED_AT : step.end;
    const reached =
      step.start <= now && (scenario !== "failed" || step.start < FAILED_AT);
    const ended = reached && end <= now;
    return {
      id: step.id,
      title: step.title,
      needs: step.needs,
      startedAt: reached ? step.start : null,
      endedAt: ended ? end : null,
      failed: failed && ended,
      expectedMs: scenario === "first" ? null : step.expectedMs,
    };
  });
}
