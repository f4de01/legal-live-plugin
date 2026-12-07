## Agent skills

### Branches

Each ticket gets its own branch off the latest `main`, named `issue-<number>-<slug>`; a docs change that belongs to no ticket uses `docs-<slug>` and is merged and pushed the same way. When it's done: `npm run check` and `npm run tests:on-base` pass, merge it into `main` locally, push `main`, then close the ticket with `gh issue close <number>`. There is no CI and no PR step; those two commands are the gate. The pre-commit hook (`.githooks/pre-commit`) runs `npm run check`, so a successful commit is the `check` gate; run `check` by hand only to debug a failing commit. When a skill says to run the full test suite at the end, the commit is that run. Before the ticket closes, each review finding left unfixed that you still judge real becomes a `needs-triage` issue; a finding you judge not to hold gets one line of reasoning in the closing comment.

`/implement-spec` uses `main` itself as the integration branch: push `main` after every ticket merge, because new agent worktrees have started from `origin/main`, not local `main` (#30's worktree in the #21–#30 run came up on code without the commits merged earlier).

Tickets that make real 法睿 searches (replay, `eval`, `probe:law-search`) run one at a time under `/implement-spec`, even when the task graph puts them on the same frontier: concurrent searches come back empty in batches, and the usage page can't tell whose minute is whose. Tickets that make no searches run alongside them freely.

### Issue tracker

Issues and specs live in this repo's GitHub Issues (via the `gh` CLI). See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### External APIs

Before writing or changing code against an external API, record one real response first: `npm run probe:law-search -- --save` and `npm run probe:gov-search -- --save` write `tools/fixtures/`, and the smoke check replays those recordings. Vendor docs and examples have been wrong (see `docs/接口/通义法睿.md`), so a hand-written fake only repeats the docs' mistakes. Record what a real call confirms in `docs/接口/`.

The same holds for signals from the streaming app: a threshold on captured audio (what counts as sound or silence) comes from levels measured on the real app with `checkpoints/01W-采集验证`, recorded in `docs/采集.md` (#42: an idle-noise floor of 1/32767 blocked the silence warning under a "non-zero means sound" rule).

Before running `npm run eval` or `probe:law-search`, read the 成本 section of `docs/评测.md`.

When writing tickets, a real replay that two tickets both need goes into one ticket's 法睿 budget, and the other ticket's acceptance points to that run (#50 stopped over budget on a `劳动-口头辞退` replay that #51 was going to run anyway).

When asking the human to check 法睿's「个人用量明细」, give each time as the site shows it: the local clock of this machine, the same one `records/` folder names use. The site sums points per minute, so put each search whose cost you want to read in a minute of its own.

### iOS

Before changing `ios/`, `src/ipad/`, or anything bundled into the iPad core (`npm run build:ipad`), read `docs/iOS开发.md`: AltStore's limits on names and file paths, the iPadOS 16 WebView's missing browser APIs, Swift unit tests, and how to build and install. A branch that changes `ios/` is built on the build machine (`gh workflow run ios.yml --ref <branch>`) before it merges, and `ios-latest` is published from `main` after. Each of these failed only on the device in #80, after every check here had passed.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
