## Issue

<!-- Name here what this pull request finishes, one issue per line, with GitHub's
closing keyword so the merge closes it:

    Closes #431
    Closes artpods56/grafY-feedback#52

The `owner/repo` prefix is required for an in-app report: GitHub will not close an issue
in the other repository from a bare `#52`. Nothing may sit between the keyword and the
number, and the line must not be inside backticks — `Fixes the report tracked in
artpods56/grafY-feedback#52` is prose, and it closes nothing. `Closes` says the issue is
fully done and verified; use `Refs #431` when this only advances it. Fill this in now: you
are not going to edit the body again at merge time. If the change belongs to no issue,
write `No issue: <one line on why>`. Never quote an in-app report here; the number is
enough. -->

## Problem

<!-- Explain the problem in a sentence or two. Include expected behavior and
reproduction steps or environment where relevant. -->

## Change

<!-- Explain how this fixes the problem. Name the surfaces the change had to
touch for the same fix (API route plus regenerated web client, Plugin plus
vendored SDK wheel, docs or ADR) and why. Split independent fixes into
separate PRs. -->

## Verification

<!-- Describe the targeted tests or manual checks you ran and the observed
results. State what you could not check, including suites that silently skip
locally (PostgreSQL-backed persistence, Docker-backed plugin runtime).
"Tests pass" alone is insufficient, and nothing else will check for you: this
repository has no CI gate, so what you write here is the only record of what was
verified.

For UI changes, include clear before/after screenshots. Upload evidence to
GitHub and embed or link it here. Never commit PR-only screenshots or assets. -->

<!-- If an agent did the work, end with the model and harness that did it. -->
