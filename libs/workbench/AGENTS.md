# Workbench builtin family rules

Read [docs/agents/node-development.md](../../docs/agents/node-development.md)
before adding or editing builtin operators under `libs/workbench/`, and
[docs/design/plugin-development.md](../../docs/design/plugin-development.md) for
the underlying ADR rationale.

Non-negotiable invariants enforced by `tests/architecture/test_import_boundaries.py`:

- Keep **every family and subpackage `__init__.py` empty**. Load families from
  `<family>.plugin` (not package roots).
- `declaration.py` owns `Plugin(...)` and artifact registrations and **never**
  imports operator modules. `plugin.py` is the manifest using
  `DECLARED.with_operators(...)` (and any family-level transform registrations).
- Operators **never** import `plugin.py` and **never** import another
  registered operator's module. Put helpers shared by operators into a
  registration-free module.
- Core value classes are noted in `grafy_core.artifacts.declared_values` at
  definition sites; do not add `_ = ...` side-effect imports or empty `NodeInput`
  subclasses.
- Put optional family-specific third-party dependencies (e.g., `pillow`,
  `openpyxl`) in the matching `[project.optional-dependencies]` extra in
  `libs/workbench/pyproject.toml` so `implementation_identity` scopes digests
  per extra.
- Expected input/domain errors must subclass `UserFacingNodeError` with bounded
  messages (`from exc`); offload CPU-heavy loops to `asyncio.to_thread`.
- Every listed operator must belong to a Task in
  `apps/api/src/grafy_api/features/catalog/definitions.py`.
