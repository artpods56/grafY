import { describe, expect, it } from "vitest";

import { nodeSpecFixture, servicePortFixture } from "../test-fixtures";
import {
  providerCapabilityLabels,
  serviceFeatureLabels,
} from "./service-features";

describe("serviceFeatureLabels", () => {
  it("maps known features and title-cases unknowns", () => {
    expect(serviceFeatureLabels(["text", "image", "pdf", "custom"])).toEqual([
      "Text",
      "Images",
      "PDF",
      "Custom",
    ]);
  });

  it("omits multimodal when text and image are already present", () => {
    expect(serviceFeatureLabels(["text", "image", "multimodal"])).toEqual([
      "Text",
      "Images",
    ]);
  });

  it("keeps multimodal when text or image is missing", () => {
    expect(serviceFeatureLabels(["text", "multimodal"])).toEqual([
      "Text",
      "Multimodal",
    ]);
    expect(serviceFeatureLabels(["multimodal"])).toEqual(["Multimodal"]);
  });
});

describe("providerCapabilityLabels", () => {
  it("reads features from a provider's service output", () => {
    const spec = nodeSpecFixture({
      operator_id: "llm.structured_extractor.provider",
      role: "provider",
      title: "LLM Structured Extractor",
      outputs: [
        servicePortFixture({
          name: "extractor",
          direction: "output",
          service_contracts: [{ id: "extract.structured", version: 1 }],
          service_features: [
            {
              contract: { id: "extract.structured", version: 1 },
              features: ["text", "image", "multimodal"],
            },
          ],
        }),
      ],
    });
    expect(providerCapabilityLabels(spec)).toEqual(["Text", "Images"]);
  });

  it("returns nothing for ordinary operators", () => {
    expect(
      providerCapabilityLabels(
        nodeSpecFixture({
          operator_id: "extract.structured",
          role: "operator",
        }),
      ),
    ).toEqual([]);
  });
});
