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

Dragging a wire from an output port, an artifact card, or an input port over
empty canvas shows a 12 × 6 cell ghost card: a real card's empty header and
plate with a shine crossing it, because nobody has said yet which node it will
be. Its socket faces the source; with punched wells it is the plate's own well,
as on a real card. The ghost moves the way a dragged card does: its cell
changes only past the drag's hysteresis, it glides there on the settle spring,
and the dashed landing outline marks where it will land. Over another card it
still follows the cursor while the outline keeps to the nearest free cell, the
same search a dropped card uses; frames drawn under cards do not count. A
release places it at the outline and the ghost glides there.

After the drop the ghost's header becomes the search: an editable title tab
that hugs what is typed, up to the plate's width. The compatible node list rises
above the stripe, or flips below the card when space near the top edge is
tight, so the ghost and its pipe stay in view. The list
groups compatible nodes in the same Pack order as Add node. The top match is
highlighted; the arrow keys move the highlight while the caret stays in the
stripe.

Placing is one step. A click on a row, or Enter on the highlighted row, inserts
and connects that node: the search closes in on the node's name and moves onto
its card's title tab, which the placed card then draws in the same spot. A node
whose card needs more room than the ghost's lands in the nearest free cell
instead, and its pipe follows. When several ports or routes
fit, the pick draws the node's card and the list offers each connection and a
Back action; a click or Enter on a connection places it. Escape or a press
outside the selector and the ghost cancels. Artifact outputs also offer
**Place output card on canvas** in the footer.

Placing inserts and connects the card in one authoring action.

A click on the title tab of a node that is already selected opens the same
search on that title, listing the nodes that could take its place without
dropping a connection: every edge finds a compatible port, no input is fed
twice, and each artifact fed to it finds an input of the same type. A pick
replaces the node in one authoring action, at the same position with every
connection carried over; its configuration and results do not carry over.
A service input's **Pick** action opens the same selector at a free slot to
the left of the consumer. A service wire drop uses its own drop point. Both
bind an unambiguous Shared Workspace credential and offer Undo. A provider
that needs a key or configuration takes selection. Otherwise the consumer
stays selected. An input with no visible provider reads **No engine enabled**.
