import type { NodeProgressSource } from "../../cell-canvas/use-node-progress";
import type { NodeProgressStore } from "../../collaboration/node-progress-store";
import {
  instanceKeyText,
  type RoomInstanceState,
} from "../../collaboration/protocol";

/** The run reducer already selected instances on the open Graph and call trail. */
export function nodeProgressSource(
  store: NodeProgressStore,
  instances: Readonly<Record<string, RoomInstanceState>>,
): NodeProgressSource {
  return {
    store,
    instanceFor(nodeId) {
      const instance = instances[nodeId];
      if (!instance || instance.state !== "running") return null;
      return {
        key: instanceKeyText(instance),
        fingerprint: instance.fingerprint,
      };
    },
  };
}
