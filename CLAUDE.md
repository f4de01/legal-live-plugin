## Agent skills

### Branches

Each ticket gets its own branch off the latest `main`, named `issue-<number>-<slug>`. When it's done: `npm run check` passes, merge it into `main` locally, push `main`, then close the ticket with `gh issue close <number>`. There is no CI and no PR step; `npm run check` is the gate.

### Issue tracker

Issues and specs live in this repo's GitHub Issues (via the `gh` CLI). See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
