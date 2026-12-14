<p align="center">
  <img src="build/icon.svg" width="96" height="96" alt="">
</p>

<h1 align="center">Corkboard</h1>

<p align="center">
  An agentic development environment built on a board: what there is to do across all your repos, in one place, handed to Claude Code and other agents, several at once, and followed to its commits.
</p>

<p align="center">
  <a href="https://github.com/agaudreau1997/corkboard/releases/latest">Download</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

![Corkboard: a card open over its board, with its sessions and commits, and Claude Code sessions in the side panel](docs/images/hero.png)

## What it's for

**One place for the work of many repos.** Corkboard is a desktop board for whatever you keep lists of: lists as columns and cards you drag between them, a mind map of the same cards to think in, a table to sort them. A project pairs a board repo with the code repos its cards are about, so the to-do lists of every repo you work on sit side by side, each project in its own colours. Each card is a Markdown file in a git repo that the app commits and syncs between your machines by itself, so your notes stay plain text: readable in any editor, versioned, never locked in an app. None of this needs an agent.

**Agents dispatched from the cards.** When a card is work for code, one click hands it to an agent session (Claude Code, Codex or Antigravity), with the card's title, description and linked cards as its prompt: in a terminal inside the app, in its own git worktree, or in the cloud. A whole list or a selection goes as one session, or as one per card in parallel, and the tab bar keeps every running session in sight, with whose turn it is. Before anything is built, *Discuss* talks a card or a whole list through with an agent and writes the outcome back into the cards.

**The work reviewed where it was asked for.** Each session reads as a conversation, with the card it works above it and the card's moves as they happen. Its *Changes* show the diff of what it did, its *Files* open the code in an editor, and the status bar keeps every code repo's branch, commits to push and pull, and uncommitted files in sight, with *Push*, *Pull*, a branch picker and the history of the branch. The card keeps its sessions, ready to resume, and the commits that name it.

## Highlights

### Board, map and table: three views of the same cards

![The board view](docs/images/board.png)

Drag cards and lists, select several and move them together, double-click to rename in place. The map lays each list out on a backdrop, draws the links between cards, and turns a double-click into a new idea.

![The map view](docs/images/map.png)

### A card knows its sessions and its commits

![A card open over its board: description, related cards, commits and Claude sessions](docs/images/drawer.png)

A card opens over its board and shows its description in Markdown, its links to cards on any board, the commits in the code repo whose `Card:` trailer names it (click one for the files it touched), and every Claude session started for it, ready to resume in a terminal.

### Sessions that show whose turn it is

![Sessions in the side panel: two waiting for you, a cloud session, one still working](docs/images/terminals.png)

Sessions are listed in the side panel under their project, and have tabs of their own: a project with running sessions has a row of the tab bar to itself, its board's tab first and a tab per session after it, and the tab that is lit fills the main area. A spinner means Claude is working, a green dot means it's your turn, a turn that ends in a session you aren't looking at says so, and *n waiting for you* in the tab bar goes to the next one. When Claude finishes a turn while the window is in the background, a desktop notification says so, and a program of yours can run on every change, for a sound or a lamp.

### Read a session as a conversation

![A session's conversation: its card above, the prompt folded, a run of reads folded to one line, the card's move to Done](docs/images/conversation.png)

A Claude Code or Codex session reads as a conversation, from the transcript the agent writes as it goes: the agent's text as Markdown, each command and edit folded to one line that opens into its output or its diff, and the card's moves as they happen. Type to the session below it, answer a permission ask with the agent's own choices, or switch to *Changes* for the session's diff (in a code editor, where the uncommitted side can be touched up), to *Files* to open a file of its folder by name (Ctrl+P) or by its text (Ctrl+Shift+F) in a code editor, or to the terminal, which keeps running behind them.

### The session knows its card

Every session Corkboard starts in a terminal is handed a small Claude Code plugin of the app's. Above the prompt it draws the card the session is for — its list, its description, the cards it links to, the commits that name it — with buttons to move it to Done or bring it up in the window, and `/corkboard-mod:card` finishes a card, notes on it or makes a new one without spending a turn. It also holds the session to the card-id rule: a commit with no `Card:` trailer is refused, and in a [work project](docs/work-mode.md) so is anything that would write a card id into the code repo.

### Git without leaving the board

Under the board and under every session, a status bar has a box for each code repo: its branch, the commits to push and to pull, and how many files are changed. *Push* and *Pull* (fast-forward only) are in the box, and a click on the branch switches the main checkout to another, or makes one. The *History* page lists the branch's commits, each with the cards its `Card:` trailers name and its files' diffs, and *Run* starts the project itself (`npm run dev`, a game) in a tab of its own, beside the agents working on it.

### Colours per project

![The same board in the Cork colours](docs/images/colours.png)

Six themes to start from and a picker per colour, kept in the board repo so every machine shows the project the same way.

## Install

Download the newest release from the [releases page](https://github.com/agaudreau1997/corkboard/releases/latest):

| Platform | Download | |
| --- | --- | --- |
| Windows | `Corkboard-Setup-<version>.exe` | An installer; updates itself. |
| | `Corkboard-<version>.exe` | Portable, no install; tells you when a new one is out. |
| Linux | `Corkboard-<version>.AppImage` | Any distribution (needs FUSE 2); updates itself. |
| | `corkboard-<version>.x86_64.rpm` | Fedora and friends: `sudo dnf install ./corkboard-*.rpm`; updates through dnf. |
| macOS | `Corkboard-<version>-arm64.dmg` | Apple silicon. Drag it to Applications; updates itself. |
| | `Corkboard-<version>.dmg` | Intel. The same. |

The Windows exes are unsigned, so SmartScreen warns on first run (*More info → Run anyway*). The Mac app isn't notarized by Apple, so macOS refuses its first open: in *System Settings → Privacy & Security*, *Open Anyway* (or `xattr -dr com.apple.quarantine /Applications/Corkboard.app`). The updates it installs itself aren't asked about. To tackle cards, install [Claude Code](https://docs.anthropic.com/en/docs/claude-code) too (or Codex, or Antigravity: see [Which agent](docs/tackling.md#which-agent)): Corkboard runs the same `claude` your terminal does.

## Quick start

1. **Add a project.** The first launch asks for one. Pick an empty folder: it becomes a board repo, with a README, a `CLAUDE.md` that tells Claude sessions the card format, and the project's main board, whose title and card key the dialog asks for. (Or pick a clone of a board repo you already have.) Give the repo a remote and the app syncs it.
2. **Fill the board.** A click on the project opens its main board: add lists and cards (*New board…* in the project's menu makes more boards). Double-click a card to rename it, click it to open it.
3. **Point it at your code.** The board's *Board settings* take the code repo its cards are about.
4. **Tackle a card.** Open it and press *Terminal* (or *Worktree*, *Cloud*). The card moves to *Doing* and a session starts in front of the board with the card as its prompt; its commits show on the card, and the session moves the card to *Done* once the work is verified.

## Documentation

- [Using Corkboard](docs/using.md): projects, boards, the three views, the menus, updates.
- [Tackling with Claude](docs/tackling.md): the tackle buttons, the prompts, commits on cards, discussions, the sessions.
- [Work mode](docs/work-mode.md): for code repos shared with teammates or clients, where Jira keys stand in for card ids.
- [The board repo](docs/board-repo.md): the files, the auto-commit and the sync.
- [Building, releases and tests](docs/development.md): running from source, packaging, releasing, testing.

## Contributing

Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Corkboard is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License in [LICENSE](LICENSE) for more details.

Copyright (C) 2026 agaudreau1997 and contributors.
