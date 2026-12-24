# ADR 0029: Tasks are the catalog's primitive; Packs bundle them

- **Status:** Proposed
- **Amends:** [ADR 0025](0025-packs-and-ocr-provider-architecture.md) section 3
  (a Pack no longer lists operators; it lists Tasks)
- **Related:** `CONTEXT.md` (Task, Area, Pack, Node catalog, Service contract,
  Provider node), `apps/api/src/grafy_api/features/catalog/definitions.py`,
  `docs/design/plugin-development.md`

## Context

A Pack did two jobs. It was the switch a Workspace owner turns on, and it was
the grouping the node picker browsed by. Its titles mixed four kinds of thing:
an area (`Maps & GIS`), a task (`Structured Extraction`, `Document OCR`), an
integration (`Label Studio`, since removed) and a research vertical
(`Historical Map Toponyms`). Browsing by Pack read as arbitrary, and a node shared by two Packs
had no stated reason to be in either.

People think in what they want done: OCR this document, pull structured data
out of that table, put these names on a map. Those goals also group, roughly,
into areas such as documents, AI and GIS.

## Decision

1. **Task** is the catalog's primitive: a code-defined goal with a plain title,
   one Area, its operator ids in usage order, and the Service contracts whose
   Provider nodes are its engines. A Task with a contract is a goal plus its
   engines; a new engine Plugin joins its Task without an edit.
2. **Area** is a fixed list in app code (Documents, AI, Maps & GIS, Tables,
   Images, Quality, Graph building), a field on a Task. It is not a third
   grouping aggregate and Packs are not reused as Areas.
3. **Pack** lists Tasks and nothing else. Its members are its Tasks' nodes and
   engines. `includes_project_graphs` moves to the Task that offers reusing
   Graphs; a Pack reports it when one of its Tasks does.
4. Only app code defines Tasks. A Plugin declares nothing about discovery.
5. Composition fails on a duplicate Task slug, a Task naming an unknown
   operator or contract, a Pack naming an unknown Task, a Task in no Pack, and
   a listed node in no Task.
6. `GET /v1/workspaces/{id}/nodes` returns `areas`, `tasks` (with
   `catalog_visible` from the Workspace's subscriptions) and each node's
   `task_slugs`. Tasks of deployment-disabled Packs are left out. MCP gains
   `list_tasks` and a `task` filter on `list_nodes`.
7. The Workbench browses by Area and Task: a Nodes tab in the side panel
   (search, add, drag onto the canvas), and Add node's tabs are Areas with
   results grouped by Task.

The discovery-only invariant of ADR 0025 holds unchanged: Tasks and Areas never
enter a Graph document, a fingerprint, an execution signature or a result.

## Consequences

- A node shared by two Tasks (Transliterate Cyrillic) appears under both in the
  Nodes tab, where each Task is read on its own, and once in Add node's flat
  keyboard list, under its first Task.
- Adding a node now means choosing its Task. That is the curation step; a
  listed node with no Task stops the API from starting.
- Pack membership is unchanged for the existing Packs: every Pack's operator
  and provider counts are the same as before this change.
