import type { CatalogTask, NodeSpec, Port } from "@/lib/api";

/**
 * A Task put together: the nodes its assembly names, top to bottom, and in
 * front of each node what its open required inputs need. An open artifact
 * input gets a file slot (where a person's file comes in; never placed as a
 * node), an open service input gets an engine, so the assembly reads as a
 * graph that would run.
 */
export interface AssemblyPart {
  /** Unique in the assembly: the operator id, or `<consumer>:<port>` for a slot or an engine. */
  readonly key: string;
  readonly kind: "node" | "engine" | "file";
  /** The node to place; null for a file slot. */
  readonly spec: NodeSpec | null;
  readonly title: string;
  readonly inputs: readonly Port[];
  readonly outputs: readonly Port[];
  /** An engine: the others that could take its place, for a swap. */
  readonly alternatives: readonly NodeSpec[];
}

export interface AssemblyWire {
  readonly source: string;
  readonly sourcePort: string;
  readonly target: string;
  readonly targetPort: string;
}

export interface TaskAssembly {
  readonly parts: readonly AssemblyPart[];
  readonly wires: readonly AssemblyWire[];
  /** The Task's nodes the assembly leaves out: other ways to do it. */
  readonly others: readonly NodeSpec[];
}

/** The engine picked for a service input, by its slot key. */
export type EngineChoice = Readonly<Record<string, string>>;

function contractKey(key: { id: string; version: number }): string {
  return `${key.id}@${key.version}`;
}

/** Provider nodes whose service output a service input takes. */
export function providersFor(
  port: Port,
  nodes: readonly NodeSpec[],
): readonly NodeSpec[] {
  const wanted = new Set((port.service_contracts ?? []).map(contractKey));
  if (wanted.size === 0) return [];
  return nodes.filter(
    (node) =>
      node.role === "provider" &&
      node.outputs.some((output) =>
        (output.service_contracts ?? []).some((key) =>
          wanted.has(contractKey(key)),
        ),
      ),
  );
}

/** The provider's output that serves `port`. */
export function servingOutput(provider: NodeSpec, port: Port): Port | null {
  const wanted = new Set((port.service_contracts ?? []).map(contractKey));
  return (
    provider.outputs.find((output) =>
      (output.service_contracts ?? []).some((key) =>
        wanted.has(contractKey(key)),
      ),
    ) ?? null
  );
}

function portTitle(port: Port): string {
  return port.title ?? port.name;
}

/**
 * The Task's assembly, or null when it has none or a node it names is not
 * offered here (a Pack switched off, a Plugin missing).
 */
export function taskAssembly(
  task: CatalogTask,
  nodes: readonly NodeSpec[],
  engines: EngineChoice = {},
): TaskAssembly | null {
  if (task.assembly.length === 0) return null;
  const visible = nodes.filter((node) => node.catalog_visible);
  const byOperator = new Map<string, NodeSpec | undefined>();
  for (const node of visible) {
    const id = node.operator_id;
    byOperator.set(id, byOperator.has(id) ? undefined : node);
  }
  const assembled = task.assembly.map((id) => byOperator.get(id));
  if (assembled.some((spec) => spec === undefined)) return null;

  const parts: AssemblyPart[] = [];
  const wires: AssemblyWire[] = task.links.map((link) => ({
    source: link.source,
    sourcePort: link.source_port,
    target: link.target,
    targetPort: link.target_port,
  }));
  const linked = new Set(
    task.links.map((link) => `${link.target}:${link.target_port}`),
  );
  for (const spec of assembled as NodeSpec[]) {
    for (const port of spec.inputs) {
      const slot = `${spec.operator_id}:${port.name}`;
      if (!port.required || linked.has(slot)) continue;
      if (port.kind === "service") {
        const candidates = providersFor(port, visible);
        const chosen =
          candidates.find((node) => node.operator_id === engines[slot]) ??
          candidates[0];
        const output = chosen ? servingOutput(chosen, port) : null;
        if (!chosen || !output) continue;
        parts.push({
          key: slot,
          kind: "engine",
          spec: chosen,
          title: chosen.title,
          inputs: [],
          outputs: [output],
          alternatives: candidates.filter((node) => node !== chosen),
        });
        wires.push({
          source: slot,
          sourcePort: output.name,
          target: spec.operator_id,
          targetPort: port.name,
        });
        continue;
      }
      const fileOutput: Port = {
        ...port,
        direction: "output",
        required: false,
      };
      parts.push({
        key: slot,
        kind: "file",
        spec: null,
        title: portTitle(port),
        inputs: [],
        outputs: [fileOutput],
        alternatives: [],
      });
      wires.push({
        source: slot,
        sourcePort: port.name,
        target: spec.operator_id,
        targetPort: port.name,
      });
    }
    parts.push({
      key: spec.operator_id,
      kind: "node",
      spec,
      title: spec.title,
      inputs: spec.inputs,
      outputs: spec.outputs,
      alternatives: [],
    });
  }
  const inAssembly = new Set(task.assembly);
  const others = task.operator_ids.flatMap((id) => {
    const spec = byOperator.get(id);
    return spec && !inAssembly.has(id) ? [spec] : [];
  });
  return { parts, wires, others };
}
