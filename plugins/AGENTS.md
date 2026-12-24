# Plugin development rules

Read [docs/agents/node-development.md](../docs/agents/node-development.md) before
adding or editing nodes under `plugins/`, and
[docs/design/plugin-development.md](../docs/design/plugin-development.md) for
the underlying ADR rationale.

Non-negotiable invariants enforced by `tests/architecture/test_import_boundaries.py`:

- Keep **every `__init__.py` empty** (package root and every subpackage).
- `declaration.py` owns `Plugin(...)` and artifact registrations and **never**
  imports operator modules. `plugin.py` is the manifest using
  `DECLARED.with_operators(...)`.
- Operators **never** import `plugin.py`, **never** import another operator's
  module, and **never** import across sibling subpackages (`features/`, `maps/`,
  `lookup/`, etc. — put shared non-operator helpers at the package root).
- `plugins/*/src` **never** imports `grafy_workbench` or another plugin; put
  shared portable math/contracts in `grafy_core.contracts.*`.
- In `plugins/ai`, keep providers completely isolated and declare each
  provider's third-party packages in its matching `[project.optional-dependencies]`
  extra (`_` -> `-`).
- Expected input/domain errors must subclass `UserFacingNodeError` with bounded,
  secret-free messages (`from exc`); offload CPU-heavy work to `asyncio.to_thread`.
- Every listed operator must belong to a Task in
  `apps/api/src/grafy_api/features/catalog/definitions.py`.
