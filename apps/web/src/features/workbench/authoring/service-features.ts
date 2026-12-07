import type { NodeSpec, Port } from "@/lib/api";

const FEATURE_LABELS: Readonly<Record<string, string>> = {
  text: "Text",
  image: "Images",
  pdf: "PDF",
  blocks: "Blocks",
  regions: "Regions",
  rationale: "Rationale",
  multimodal: "Multimodal",
};

function titleCaseFeature(feature: string): string {
  if (!feature) return feature;
  return feature.charAt(0).toUpperCase() + feature.slice(1);
}

/**
 * Human-readable capability pills for a provider's advertised
 * `service_features`. Omits `multimodal` when both `text` and `image` are
 * already present so the row stays `Text`, `Images`.
 */
export function serviceFeatureLabels(
  features: readonly string[],
): readonly string[] {
  const hasText = features.includes("text");
  const hasImage = features.includes("image");
  const labels: string[] = [];
  const seen = new Set<string>();

  for (const feature of features) {
    if (feature === "multimodal" && hasText && hasImage) continue;
    const label = FEATURE_LABELS[feature] ?? titleCaseFeature(feature);
    if (seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
  }
  return labels;
}

/** Unique feature strings declared across a provider's service outputs. */
export function providerServiceFeatures(
  spec: Pick<NodeSpec, "outputs">,
): readonly string[] {
  const features: string[] = [];
  const seen = new Set<string>();
  for (const port of spec.outputs) {
    for (const feature of featuresOnPort(port)) {
      if (seen.has(feature)) continue;
      seen.add(feature);
      features.push(feature);
    }
  }
  return features;
}

export function providerCapabilityLabels(
  spec: Pick<NodeSpec, "role" | "outputs">,
): readonly string[] {
  if (spec.role !== "provider") return [];
  return serviceFeatureLabels(providerServiceFeatures(spec));
}

function featuresOnPort(port: Port): readonly string[] {
  const features: string[] = [];
  for (const entry of port.service_features ?? []) {
    for (const feature of entry.features) {
      features.push(feature);
    }
  }
  return features;
}
