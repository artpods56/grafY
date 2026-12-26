import type { ArtifactTypeKey, NodeSpec, Port } from "@/lib/api";
import { isConfigPortName } from "./config-input-ports";

const MAX_DYNAMIC_PORTS_PER_DIRECTION = 256;

const DECLARATION_KEYS = new Set([
  "name",
  "artifact_type",
  "shape",
  "required",
  "title",
  "description",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}

function isIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    // Core counts Unicode code points, not UTF-16 code units.
    [...value].length <= 255 &&
    value === value.trim() &&
    !value.startsWith("\u0085") &&
    !value.endsWith("\u0085")
  );
}

function artifactType(value: unknown): ArtifactTypeKey | null {
  if (!isRecord(value) || Object.keys(value).length !== 2) return null;
  const { id, schema_version } = value;
  if (
    !isIdentifier(id) ||
    typeof schema_version !== "number" ||
    !Number.isSafeInteger(schema_version) ||
    schema_version < 1
  )
    return null;
  return { id, schema_version };
}

function readPort(value: unknown, direction: Port["direction"]): Port | null {
  if (!isRecord(value)) return null;
  if (Object.keys(value).some((key) => !DECLARATION_KEYS.has(key))) return null;

  const {
    name,
    shape = "one",
    required = true,
    title = null,
    description = null,
  } = value;
  if (!isIdentifier(name) || name.includes("@") || isConfigPortName(name))
    return null;
  if (shape !== "one" && shape !== "many") return null;
  if (typeof required !== "boolean") return null;
  if (title !== null && typeof title !== "string") return null;
  if (description !== null && typeof description !== "string") return null;
  const key = artifactType(value.artifact_type);
  if (!key) return null;

  return {
    name,
    direction,
    kind: "artifact",
    artifact_type: key,
    artifact_type_variable: null,
    also_accepts: [],
    service_contracts: [],
    shape,
    accepted_shapes: [shape],
    instance_plugs: false,
    variadic: false,
    required,
    shape_field: null,
    title,
    description,
    exclusive_group: null,
  };
}

export function schemaFieldNames(
  schema: NodeSpec["input_schema"] | undefined,
): string[] {
  const properties = schema?.properties;
  return isRecord(properties) ? Object.keys(properties) : [];
}

function appendPorts(
  ports: readonly Port[],
  schema: NodeSpec["input_schema"],
  direction: Port["direction"],
  declarations: unknown,
): readonly Port[] {
  if (!Array.isArray(declarations) || !declarations.length) return ports;
  const seen = new Set(schemaFieldNames(schema));
  for (const port of ports) seen.add(port.name);
  const added: Port[] = [];
  for (const declaration of declarations) {
    const port = readPort(declaration, direction);
    if (!port || seen.has(port.name)) continue;
    seen.add(port.name);
    added.push(port);
    if (added.length >= MAX_DYNAMIC_PORTS_PER_DIRECTION) break;
  }
  return added.length ? [...ports, ...added] : ports;
}

/** Mirror Core's read_dynamic_ports while a manifest is being edited. */
export function appendDynamicPorts(
  spec: NodeSpec,
  manifest: unknown,
): NodeSpec {
  if (!isRecord(manifest)) return spec;
  const inputs = appendPorts(
    spec.inputs,
    spec.input_schema,
    "input",
    manifest.inputs,
  );
  const outputs = appendPorts(
    spec.outputs,
    spec.output_schema,
    "output",
    manifest.outputs,
  );
  if (inputs === spec.inputs && outputs === spec.outputs) return spec;
  return { ...spec, inputs, outputs };
}
