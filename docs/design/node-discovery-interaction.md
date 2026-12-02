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
2. **Connect a node** opens at a free canvas slot. It lists consumers for an output and producers for an input, including service providers.

Artifact types and collection shapes are the browse source of truth. Existing
port compatibility (`connectionRoutesFor` and collection-mode rules) remains
authoritative for connections. No backend discovery tags or plugin API changes.

## Add node filters

Replace goal categories (`Suggested`, `Add data`, `Transform`, `Analyze`,
`Present`) with:

| Filter         | Match rule                                                                       |
| -------------- | -------------------------------------------------------------------------------- |
| All            | Every catalog-visible node                                                       |
| Text           | Any input or output using `scalar.text` or a `text.*` artifact                   |
| Images         | Any input or output using an `image.*` artifact                                  |
| Tables         | Any input or output using a `table.*` artifact                                   |
| Spatial        | Any input or output using a `geo.*` artifact                                     |
| Prompts        | Any input or output using a `prompt.*` artifact                                  |
| Sequences      | Declared output shape `many`, or accepted input shapes include `many`            |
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

## Connect a node

Dragging a wire from an output port, an artifact card, or an input port shows a
12 × 6 cell footprint with the same animated dotted landing outline the canvas
uses while a card is dragged. Its socket faces the source. When the footprint
overlaps a card, the outline reads **No space** and releasing the wire cancels
the gesture.

A free drop opens a searchable list whose search bar docks directly on the
footprint's header line (matching the selected card header pill), with the
compatible node list rising above it — or flipping below the card when space
near the top edge is tight. It groups compatible nodes in the same Pack order
as Add node. A solid pipe ending in a circle connector connects the source to
the empty socket without being obscured by the selector. Hover highlights a
row. A click or arrow key selects it, checks the row, updates the header
placeholder to the selected node title, and draws the actual card in place
beneath the header with its matching socket at the drop. The card may need more
space than the initial footprint. A blocked preview shows **No space**.

A second click on the row, a double-click, Enter, or a click on the preview
confirms the selection. From an empty selection, Enter first selects the top
match. When several ports or routes fit, the list offers each connection and
a Back action. Escape or a press outside the selector and preview cancels.
Artifact outputs also offer **Place output card on canvas** in the footer.

Confirmation inserts and connects the previewed card in one authoring action.
A service input's **Pick** action opens the same selector at a free slot to
the left of the consumer. A service wire drop uses its own drop point. Both
bind an unambiguous Shared Workspace credential and offer Undo. A provider
that needs a key or configuration takes selection. Otherwise the consumer
stays selected. An input with no visible provider reads **No engine enabled**.
