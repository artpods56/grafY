# Canvas lab reference

Run `bun install` in `apps/web` in a fresh worktree. Run `just lab-web 3301`
from the repo root. Choose a free loopback port per worktree. The recipe sets
`NEXT_PUBLIC_GRAFY_DEV_SESSION=1`, so the sandbox renders with its recorded
registry and skips the API session request.

```text
http://127.0.0.1:3301/sandbox/cell-canvas?nodes=ask-model,schema-builder&tab=nodes&lab=1:well:punched,fill:72&sel=ask-model&theme=dark&freeze=1&inspect=1
```

| Query | Effect |
| --- | --- |
| `lab=1:<key>:<value>,…` | Overrides canvas appearance and routing. `help=1` lists keys, allowed values, and ranges. |
| `fixture=ask-a-model@1` | Uses the versioned fixture catalog. Omit it to use the same catalog by default. |
| `fixture=branches@1` | Shows a fixed graph with one shared Text input, two Schema Builders and two Extract structured data operators. Switch back to **Standard** to use `nodes` again. |
| `nodes=ask-model,schema-builder,text-input` | Shows the named nodes in the canvas. Omit `nodes` for Ask a model. Use `nodes=` for an empty canvas. |
| `tab=nodes` | Opens the Nodes tab. Omit the parameter to open Canvas. |
| `sel=ask-model` | Selects the card and uses its selected chrome. |
| `hot=port:ask-model/input:messages` | Highlights the input named `messages`. The address is `port:<card-id>/<input-or-output>:<port-id>`. `hover` accepts the same address. |
| `zoom=1` | Centres the card at 100%. Values range from 0.15 to 2. Omit the parameter to fit. |
| `freeze=1` | Disables CSS transitions and animations in the fixture. |
| `theme=light` or `theme=dark` | Sets the fixture's colour scheme. Omit the parameter to inherit the app theme. |
| `inspect=1` | Publishes geometry at `window.__grafy` and prints a card summary in the browser console. |

Use **Canvas** for appearance, pipe routing, zoom, and render diagnostics.
Use **Nodes** to choose visible nodes, select a node, or highlight one of its ports.
The controls update the query without reloading. **Copy link** copies the current
URL. **Reset** clears the render options. Use a fixed viewport and zoom for
geometry comparisons.

## Comparing connections

Open **Canvas → Connections**. Glass is the default. Lines follows the router
with crisp strokes. Curves bends between facing ports wherever a smooth path
is clear and keeps the router's detour around obstacles. Fibre remains available.
Selecting Lines or Curves also selects **Under cards → Avoid**. The next row
lets you change that to **Prefer gaps** or **Free** for any style. **Pipe
routing** still controls exits and depth. **Blur** applies to Glass and Fibre.
**Reset** restores Glass and Free. In the sandbox it resets the fixture too.

Compare all three styles with the same graph and routing policy.

```text
/sandbox/cell-canvas?fixture=branches@1&lab=1:pipe:glass,under:avoid
/sandbox/cell-canvas?fixture=branches@1&lab=1:pipe:lines,under:avoid
/sandbox/cell-canvas?fixture=branches@1&lab=1:pipe:curves,under:avoid
```

In a URL, `pipe` and `under` are independent. Omitting `under` means Free.
Hover or select a connection to trace its route. Unrelated paths fade but
remain selectable. Isolate dims paths outside the active graph further and
removes their pointer targets until you leave isolation.

## Inspection and Workbench access

`window.__grafy` contains `look`, `routing`, and a live `cards` snapshot.
Each card has an `id`, `rect`, `ports`, and `tabs`. Port entries include a
direction and centre. Tab entries include the row. Rectangles report viewport
CSS pixels after zoom. The DOM hooks are `data-cell-card`, `data-card-id`,
`data-port-id`, `data-port-direction`, `data-port-tab`, and `data-port-row`.

For an authenticated workbench, use a normal dev server: every dev build has
the lab. An account named in `GRAFY_OPERATOR_EMAILS` gets it in any build,
production included. Open **Canvas lab** from the canvas context menu. The workbench accepts the same
versioned appearance and routing query. Existing grid preferences apply until
the URL sets `grid`.

The sandbox needs no API process. When a task needs the running API, reuse its
session and workspace root. The API holds an exclusive workspace lock. Stop
only processes whose PIDs you captured when starting them.
