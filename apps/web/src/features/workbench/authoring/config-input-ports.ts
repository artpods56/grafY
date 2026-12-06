/**
 * Config settings a connection or a Library origin may set in place of the
 * typed value. A node declares each bindable setting as an input port named
 * `config.<field>` in `config_input_ports`, beside its ordinary `inputs`.
 *
 * Those ports wire, validate and attach like any other input, so lookups that
 * resolve a `to_port` go through {@link findInputPort} and walks over what a
 * node accepts go through {@link bindableInputPorts}.
 *
 * On a card a setting is either inline, its editor in the config band with no
 * socket, or a port: a row in the top input-port band like any other input.
 * It is a port while an edge or an origin fills it, or once a person promotes
 * it (see {@link configPortSectionKey}); its editor leaves the band meanwhile.
 *
 * A config port is optional, takes one value and never maps a run.
 */
import type { NodeSpec, Port } from "@/lib/api";

export const CONFIG_PORT_PREFIX = "config.";

type InputsOf = Pick<NodeSpec, "inputs"> &
  Partial<Pick<NodeSpec, "config_input_ports">>;

/** The `to_port` that feeds config field `field`. */
export function configPortName(field: string): string {
  return `${CONFIG_PORT_PREFIX}${field}`;
}

/** Whether `portName` names a config setting rather than an input. */
export function isConfigPortName(portName: string): boolean {
  return portName.startsWith(CONFIG_PORT_PREFIX);
}

/** Whether `port` feeds a config setting. */
export function isConfigInputPort(port: Pick<Port, "name" | "config_field">) {
  return Boolean(port.config_field) || isConfigPortName(port.name);
}

/** The config field a `config.<field>` port names, or `null` for any other. */
export function configFieldOfPort(portName: string): string | null {
  if (!isConfigPortName(portName)) return null;
  const field = portName.slice(CONFIG_PORT_PREFIX.length);
  return field.trim() === "" || field !== field.trim() ? null : field;
}

/** The node's bindable settings, as input ports. */
export function configInputPorts(spec: InputsOf | null | undefined): Port[] {
  return [...(spec?.config_input_ports ?? [])];
}

/** Every port an edge or an origin may target: inputs, then settings. */
export function bindableInputPorts(spec: InputsOf | null | undefined): Port[] {
  if (!spec) return [];
  const config = spec.config_input_ports ?? [];
  return config.length > 0 ? [...spec.inputs, ...config] : [...spec.inputs];
}

/** The input or the config port called `name`, if the node declares it. */
export function findInputPort(
  spec: InputsOf | null | undefined,
  name: string,
): Port | undefined {
  if (!spec) return undefined;
  return (
    spec.inputs.find((port) => port.name === name) ??
    spec.config_input_ports?.find((port) => port.name === name)
  );
}

/** Whether the node declares an input or a config port called `name`. */
export function hasInputPort(
  spec: InputsOf | null | undefined,
  name: string,
): boolean {
  return findInputPort(spec, name) !== undefined;
}

/** The config fields among `targetPorts`, the ports a node's edges and origins fill. */
export function boundConfigFields(
  targetPorts: Iterable<string>,
): ReadonlySet<string> {
  const fields = new Set<string>();
  for (const portName of targetPorts) {
    const field = configFieldOfPort(portName);
    if (field) fields.add(field);
  }
  return fields;
}

interface DocumentConnections {
  readonly edges: readonly {
    readonly to_node: string;
    readonly to_port: string;
    readonly enabled?: boolean | null;
  }[];
  readonly origins: readonly {
    readonly to_node: string;
    readonly to_port: string;
  }[];
}

/** The settings of `nodeId` an enabled edge or an origin of `document` fills. */
export function boundConfigFieldsInDocument(
  nodeId: string,
  document: DocumentConnections,
): ReadonlySet<string> {
  const ports: string[] = [];
  for (const edge of document.edges) {
    if (edge.to_node === nodeId && edge.enabled !== false) {
      ports.push(edge.to_port);
    }
  }
  for (const origin of document.origins) {
    if (origin.to_node === nodeId) ports.push(origin.to_port);
  }
  return boundConfigFields(ports);
}

/**
 * The key under a card's config sections that keeps an unwired setting in
 * the port band. Promotion is a view of the card like an open group: it
 * never reaches the document, and an edge or an origin into the setting
 * keeps it a port without one.
 */
export function configPortSectionKey(field: string): string {
  return `port:${field}`;
}

/** Whether a person promoted `field` to a port on a card with `sections`. */
export function isConfigFieldPromoted(
  sections: Readonly<Record<string, boolean>> | undefined,
  field: string,
): boolean {
  return sections?.[configPortSectionKey(field)] === true;
}
