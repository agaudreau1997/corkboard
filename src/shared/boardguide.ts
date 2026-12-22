// The CLAUDE.md a board repo gets: the card format, for the Claude sessions the tackle and discuss
// prompts send there and for anyone editing the cards by hand. A new board repo gets it beside
// its README; an existing one only when its owner says yes, since the app adds no files unasked.
//
// Other agents read another file by themselves (Codex and Antigravity `AGENTS.md`), so the repo
// also gets an AGENTS.md that only points to CLAUDE.md: one guide, never two that drift apart.
// The prompts don't rely on either being loaded: they name the guide by its path, which every
// agent can read, since a session starts in the code repo, where none loads the board repo's file.
// Written for any board repo, so it names no board, key or folder of anyone's. A work project's
// guide (project.json's `work`) ends with the Jira rule in place of the `Card:` trailer: its code
// repos are shared with people who never see the board. A guide already there is never rewritten,
// which is why the work-mode prompts say outright that they override it.

export const BOARD_GUIDE_FILE = 'CLAUDE.md'

/** The file agents other than Claude Code read by themselves, which points to the guide. */
export const AGENTS_GUIDE_FILE = 'AGENTS.md'

/** The board repo's AGENTS.md: a pointer to its CLAUDE.md, for an agent started in the repo itself. */
export function agentsPointer(name: string): string {
  return `# ${name}

Task boards, read and edited by the Corkboard app. Before reading or changing anything here, read [${BOARD_GUIDE_FILE}](${BOARD_GUIDE_FILE}) beside this file: it describes the card format and this repo's rules, whichever agent you are. Above all, **never commit, pull or push in this repo**: the app commits and syncs it itself.
`
}

/** The board repo's CLAUDE.md, titled with the repo's name. */
export function boardGuide(name: string, opts: { work?: boolean } = {}): string {
  return `# ${name}

Task boards, read and edited by the Corkboard app. Plain files, versioned in git: the app commits every change itself a few seconds after it, and syncs the repo with its remote (pull and push), so **never commit, pull or push in this repo**; edit the files and leave them. When you change a card, also set its \`updated:\` to the current time (ISO, UTC): when two machines changed the same card, the sync keeps the side edited last.

## Layout

- Every folder holding a \`board.json\` is a board. A board folder may hold other board folders: those are its child boards.
- \`board.json\`: \`key\` (the card id prefix, unique in the repo), \`title\`, \`lists\` (ordered \`{ id, title, sort, complete }\`: \`sort\` is how the list orders its cards: \`manual\`, by \`pos\`; \`updated\`, last changed first; \`newest\`, \`oldest\`, \`number\` or \`title\`. Unset, the list \`flow.done\` names sorts by \`updated\` and the others are \`manual\`. \`complete: true\` marks a list whose cards are complete: the app's moves (and \`move_card\`) tick a card moved in and untick one moved out; while no list has the key, \`flow.done\` counts as marked. A \`list:\` edited by hand doesn't change \`complete\`), \`codeRepo\` (the code repo its cards' commits live in; child boards inherit it), \`repos\` (when its cards span several code repos: \`{ name, path, about }\` each, the main one first, whose path \`codeRepo\` repeats), \`children\` (the board's lists and child boards in the order the board view lays them out, \`{ list: <id> }\` or \`{ board: <folder> }\`; \`lists\` stays in step with it, and a list or board it leaves out takes its place anyway), \`flow.doing\` / \`flow.done\` (the list ids the app's tackle buttons move cards to), \`flow.failures\` (the list id sessions share known test failures in, below; child boards with no code repo of their own inherit it), \`promptNotes\` (added to every prompt the app sends for its cards), \`archived\` (\`true\`: the board and its child boards are retired, kept as they are; the app adds no cards to them).
- \`cards/<ID>.md\`: one card per file, named by its id (\`TASK-12.md\`). YAML front matter, then the description in Markdown.
- \`cards/<ID>/\`: the card's images (pasted or dropped into its description in the app), named by a hash of their bytes. The description shows each by its path relative to the card file, \`![](TASK-12/3f2a9c01d4e5b6a7.png)\`, which is also where to read it. To add one by hand, put a PNG, JPEG, GIF or WebP of at most 1 MB in that folder and link it the same way.
- \`map.json\`: the map view's node positions and filters. Leave it to the app.

## A card

\`\`\`markdown
---
id: TASK-12
title: Add an export button
list: todo            # a list id from board.json; null = an idea that only lives on the map
pos: 11264            # order inside a list sorted \`manual\`, smaller first
created: 2026-09-20T12:28:50.000Z
updated: 2026-09-28T02:21:47.658Z
labels: [ui]
links: [TASK-3, IDEA-40]   # related cards on any board (the map's edges)
after: [TASK-9]       # cards of this board to be done before it: a tackle of several works them first
sessions: [...]       # agent sessions the app started for it (Claude Code, or the agent: named); leave as is
uid: 0f8e2c1a-5b7d-4e3f-9a6b-2c4d8e1f0a3b   # its own identifier; never change it
---
Description.
\`\`\`

Other keys the app knows: \`due\` (a date), \`complete: true\`, \`archived: true\`, \`jira\` (the Jira issue key the card is tracked as, \`jira: ABC-123\`), \`repos\` (on a board with several code repos, the names of those its work touches, \`repos: [engine]\`; none, all of them), \`cover\` (an image of its \`cards/<ID>/\` folder, named as a description would name it, shown on its face on the board; it needn't be in the description: \`cover: TASK-12/3f2a9c01d4e5b6a7.png\`). Keys it does not know are kept as they are.

- **Move a card**: change \`list:\` to another list id of its board. Keep \`pos:\`: most lists are \`manual\`, where the old number sorts the card among the others, and a sorted one places the card itself.
- **New card**: \`cards/<KEY>-<n>.md\` with the next free number on that board, and \`id\`, \`title\`, \`list\`, \`pos\`, \`created\` and \`updated\` set. Leave \`uid\` out: the app gives the card one.
- **\`uid\`** is how the app tells two cards made under one id on two machines apart: never change or copy it. A sync that finds such a pair gives this machine's card a new number and records the old id under \`renumbered\`; leave that as it is too.
- **Archive** a card with \`archived: true\`; never delete card files.
- **Move a card to another board** by moving its file (and its \`cards/<ID>/\` folder of images, when it has one) into that board's \`cards/\` folder and setting \`list:\` to one of that board's lists. It keeps its id, so its commits and links still find it.
- A card titled \`---\` (any run of dashes) is a divider inside its list, not work.

## Known test failures

A board whose \`flow.failures\` names a list keeps the failing and flaky tests there that a session came across but didn't cause, one card each with the test's name in its title, so that each session doesn't diagnose them again. Look there before running the code repo's tests. When a test fails that your change didn't break (rerun it, and run it on the commit you started from), add what you saw to the card that covers it, or make one: the error, how to reproduce it, whether it is flaky or fails every time, and what you found, linked to the card you were working on. Leave the fix to whoever takes that card, unless the failure blocks yours.

${opts.work ? workSection() : trailerSection()}`
}

function trailerSection(): string {
  return `## Cards and code

Every commit in a code repo that works on a card carries a trailer naming it, one per card:

\`\`\`
Card: TASK-12
\`\`\`

The app reads the code repo's history for those trailers and shows the commits on the card.
`
}

function workSection(): string {
  return `## Cards and code

This is a work project (\`project.json\` at the root says \`"work": true\`): its code repos are shared with teammates and clients who never see this board, and Jira tracks the work. So **never write a card id of this board** (\`TASK-12\`) in anything that goes into a code repo or its remote: not in a commit message, a branch name, a PR title or description, code, a comment or a file. No \`Card:\` trailers.

The identifier there is the card's Jira key, kept in its front matter as \`jira: ABC-123\`: name it in every commit message, in the branch name and in the PR title. A card with no \`jira:\` yet has no key: ask for it before the first commit, then write it into the card (with \`updated:\`). The app shows the code repo's commits whose message names the key on the card.
`
}
