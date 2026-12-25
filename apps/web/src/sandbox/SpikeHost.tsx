"use client";

import type { ReactElement } from "react";

import type { SpikeId } from "./catalog";
import { CellCanvasSpike } from "./spikes/cell-canvas/CellCanvasSpike";
import { CredentialsSpike } from "./spikes/credentials/CredentialsSpike";
import { LineageCanvasSpike } from "./spikes/lineage-canvas/LineageCanvasSpike";
import { PortTypesSpike } from "./spikes/port-types/PortTypesSpike";
import { PresenceSpike } from "./spikes/presence/PresenceSpike";
import { ReviewSpike } from "./spikes/review/ReviewSpike";
import { SheetsSpike } from "./spikes/sheets/SheetsSpike";
import { StudioThemeSpike } from "./spikes/studio-theme/StudioThemeSpike";
import { UiKitSpike } from "./spikes/ui-kit/UiKitSpike";

const HOSTS: Record<SpikeId, () => ReactElement> = {
  "port-types": PortTypesSpike,
  "cell-canvas": CellCanvasSpike,
  "ui-kit": UiKitSpike,
  "studio-theme": StudioThemeSpike,
  credentials: CredentialsSpike,
  sheets: SheetsSpike,
  presence: PresenceSpike,
  review: ReviewSpike,
  "lineage-canvas": LineageCanvasSpike,
};

export function SpikeHost({ spikeId }: { spikeId: SpikeId }) {
  const Spike = HOSTS[spikeId];
  return <Spike />;
}
