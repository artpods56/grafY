# Application-owned node families

[ADR 0017](../adr/0017-plugins-are-application-code-in-process.md) replaces the
published Plugin runtime with one static, in-process registry. The same family
tuple supplies development, test and production. Installing a package alone does
not expose it in the catalog; the application composition must register it.

A family owns its node declarations, artifact contracts and resolver/writer
factories. It depends inward on `grafy_core`, without importing API routes or
concrete storage adapters. HTTP routes remain application-owned. The API composes
all registered artifact contracts before building upload extension claims,
execution materializers and artifact readers. Families that consume another
family's type carry the same exact contract as a dependency.

Every registered operator is identified by its own source and locked dependencies
([ADR 0020](../adr/0020-projects-hold-graphs-and-results-belong-to-nodes.md)), and
a stored result is reusable while that identity is unchanged. Historical artifacts
and execution records remain readable after a deployment that changes it.

Node secrets keep their existing encryption and authenticated-data versions.
The registry supplies declarations and config dependencies, so a historical
release does not need to exist to resolve a secret for a registered operator.
Workspace and saved-revision checks still bind each run to its authorized graph.

The release tables are gone: the one baseline revision never creates them, so no stored
release, installation, selection or revocation row exists to read, and the release
descriptor types are gone with them. The publication service, the Docker sandbox, the guest protocol and the egress broker are
gone, along with the `grafy plugin` and `network-policy` command groups that drove them.
Graph Modules retain their separate immutable publication model.
