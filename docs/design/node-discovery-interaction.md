# Node discovery interaction

- **Status:** Accepted for implementation
- **Date:** 2026-08-12
- **Audience:** Designers and engineers implementing Add node and canvas
  connect-to-empty discovery
- **Document type:** Explanation — interaction decisions for browse and connect
- **Related:** [Project Graphs on the canvas](project-graphs.md)

## Summary

Node discovery has two surfaces that share one frontend filtering model:

1. **Add node** — global browse/insert for operators, the Graph boundary operators, and the sibling Graphs of the open Project as call nodes.
2. **Continue from {port}** opens when a wire drag ends on empty canvas. The
   picker lists consumers for an output and producers for an input.

Artifact types and collection shapes are the browse source of truth. Existing
port compatibility (`connectionRoutesFor` and collection-mode rules) remains
authoritative for connections. No backend discovery tags or plugin API changes.

## Add node filters

Replace goal categories (`Suggested`, `Add data`, `Transform`, `Analyze`,
`Present`) with:

| Filter | Match rule |
| --- | --- |
| All | Every catalog-visible node |
| Text | Any input or output using `scalar.text` or a `text.*` artifact |
| Images | Any input or output using an `image.*` artifact |
| Tables | Any input or output using a `table.*` artifact |
| Spatial | Any input or output using a `geo.*` artifact |
| Prompts | Any input or output using a `prompt.*` artifact |
| Sequences | Declared output shape `many`, or accepted input shapes include `many` |
| Project Graphs | Call nodes for the sibling Graphs the open Graph may call without making a cycle |

These families are a frontend projection over exact registered artifact
contracts, not backend discovery tags. A node may appear in several families;
unrecognized plugin artifact namespaces remain discoverable through **All** and
search until the family model is deliberately extended.

Default filter is **All nodes**, sorted by title then stable operator identity.
Search intersects the active filter and scans titles, descriptions, plugins,
ports, configuration fields, artifact titles, and artifact IDs. Clearing search
preserves the filter.

## Result and detail density

Result rows show purpose only: title and a two-line description. Selecting a
row inspects without mutation. Insertion happens from the inspector action, or
from Enter on the focused result.

The inspector renders a canvas-faithful preview of the selected node: the same
chrome, port rail, and configuration fields the operator will have on the
graph. Input ports sit to the left and output ports to the right. Port color
comes from the registered artifact type; sequence shape is marked on the tab
and handle. Nodes with no inputs or outputs explicitly read **Start** or
**End**. This makes the catalog visual without requiring plugin authors to
supply bespoke icons or discovery tags.

Default inspector (operators): the node preview, purpose, required inputs,
produced outputs, and configuration requirements. **Works with** sits under
that summary and is scoped to one port at a time — the first input by default,
or a port chosen from the preview or the Works with menu. Suggested nodes are a
single list; choosing one inspects that node in the catalog. Artifact IDs,
schema versions, operator identity, cardinality rules, conversions, and full
port/config schema live behind **Technical details**.

A call node uses the same preview and port-scoped Works with list; its ports are
the callee's interface.

## Continue from {port}

When a wire from a port or artifact card ends on empty canvas, **Continue from
{port title}** opens at the drop point. The pipe leads to the picker's edge so
the person can see which connection they are completing. Search appears when
the picker has more than five results.

Each compatible node appears once. Selecting a node with one compatible route
creates and connects it immediately. With several routes, the same picker lists
the exact ports and routes before confirmation. Escape or an outside click
dismisses the picker. Back returns to the candidate list.

The new card's chosen socket lands on the nearest point of the canvas grid to
the drop. Insertion and connection submit together through the semantic
authoring path. The new card takes selection.

A drop from a service input is that same popup, and each engine row adds a
credential readiness badge, capability pills, and the node's two-line
description. Confirming a row places that provider at the drop and connects
it. The provider takes selection when it still needs an API key or mandatory
configuration; otherwise the consumer stays selected. Placing the consumer
does not open a follow-up picker and does not add a provider. The unsatisfied
service input waits on the card: **Pick** when a provider is visible, **No
engine enabled** otherwise. **Pick** lists the same engines beside the port,
and the chosen provider lands to the left of the consumer.
