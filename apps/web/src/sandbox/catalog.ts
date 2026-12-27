export const SPIKES = [
  {
    id: "cell-canvas",
    title: "Canvas lab",
    question: "How does the workbench card render with these canvas settings?",
  },
  {
    id: "graph-frames",
    title: "Graph frames",
    question:
      "Can a person tell the Graphs of one canvas apart, and move work between them by hand?",
  },
  {
    id: "port-types",
    title: "Port types",
    question: "Where should a generic port show its resolved type?",
  },
  {
    id: "ui-kit",
    title: "Component kit",
    question: "What does each kit part look like at every size it declares?",
  },
  {
    id: "studio-theme",
    title: "Studio theme workbench",
    question:
      "How do the app shell and UI kit feel when aligned with the cool, floating studio aesthetic of the canvas?",
  },
  {
    id: "credentials",
    title: "Node credentials dialog",
    question: "How does a node's credentials dialog read in each state?",
  },
  {
    id: "sheets",
    title: "Phone sheets",
    question:
      "Does a non-modal sheet's drag stay apart from the canvas pan and the page pinch on a phone?",
  },
  {
    id: "presence",
    title: "Who is here",
    question:
      "Can a person see who is on the canvas, go to them and follow them without losing the camera?",
  },
  {
    id: "review",
    title: "Review reader",
    question:
      "Does Review read a long output page by page, beside its source, on a desk and on a phone?",
  },
  {
    id: "run-swimlane",
    title: "Run timeline",
    question:
      "Does a Run read better in the Runs panel as parallel lanes or as one row per step?",
  },
] as const;

export type SpikeId = (typeof SPIKES)[number]["id"];

export function getSpike(id: string): (typeof SPIKES)[number] | undefined {
  return SPIKES.find((spike) => spike.id === id);
}
