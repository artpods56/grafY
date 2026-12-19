# 0033. Separate table identity from Review evidence

Accepted

Producers declare optional column identity hints (natural key, content hash,
ordinal or run metadata) and may pair an output with a candidate port.
Hints guide authoring only. Review stores the chosen key and exclusions in
its configuration. A natural key survives edits that change a content hash.
Record Lineage traces a particular run. A missing key leaves an orphan.

Review derives record_key from the configured column. Single-row keys must
be unique. Candidate source (group or related) and candidate ID are separate.
Python computes based_on_hash from resolved column IDs, mode, sorted exclusions,
ordered projected item rows and the selected related row. All fields count
unless explicitly excluded. Keys, joins, configured coordinates and overridden
fields stay protected. A note edit preserves the original evidence. A valid
manual pin supplies its own coordinates independently of producer changes.

Edit and Use read evidence from the queue and submit through the same scoped
decisions endpoint. The server validates the evidence against current inputs
and configuration before writing. There is no client hash implementation,
legacy hash interpretation or automatic reassignment of orphaned decisions.
Rerun affected producers and review again when replacing old artifacts.
