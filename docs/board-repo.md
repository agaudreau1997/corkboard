# The board repo

Corkboard keeps no database. A project's boards are a git repo of plain files: folders, JSON and Markdown, which people and Claude sessions read and edit by hand as readily as the app does. The `CLAUDE.md` the app offers a board repo describes the same format for the sessions it starts; the `AGENTS.md` beside it, which agents other than Claude Code read by themselves, only points to it, so there is one guide to keep. The prompts name the guide by its path, whichever agent a session runs.

## Layout

```
moon-base/                  the board repo
├── CLAUDE.md               the card format, for agent sessions and hand edits
├── AGENTS.md               a pointer to CLAUDE.md, for Codex and Antigravity (optional)
├── theme.json              the project's colours (optional)
├── project.json            the project's settings: work mode, main board, icon (optional)
└── game/                   a board
    ├── board.json          its key, title, lists, code repo, flow, run command
    ├── map.json            the map view's positions and backdrops
    ├── cards/
    │   ├── MB-1.md
    │   ├── MB-1/           MB-1's images
    │   │   └── 3f2a9c01d4e5b6a7.png
    │   └── MB-2.md
    └── ideas/              a child board: a sub-folder with its own board.json
        ├── board.json
        └── cards/
```

- **`board.json`**: `key` (the card id prefix, unique in the repo), `title`, `lists` (in order, each `{ id, title }` with an optional `color`, `sort`, `archived` and `complete`: `true` when a card moved in by the app is ticked complete and one moved out unticked; while no list has the key, `flow.done` acts as if it had it, and `complete: false` on it turns that off), `children` (the board's lists and child boards in the order the board view lays them out, e.g. `[{ "list": "todo" }, { "board": "qa" }, { "list": "done" }]`, a child board by its folder: below), `codeRepo` (the code repo its cards' commits live in, inherited by child boards), `repos` (the code repos, when its cards span several: below), `flow.doing` / `flow.done` (the lists a tackle moves a card to, and the one a session moves it to once it's verified), `flow.failures` (the list sessions share [known test failures](tackling.md#the-prompt) in; inherited by child boards that name no code repo of their own), `promptNotes` (added to every prompt the board sends), `run` (`{ command, close }`: the command line the status bar's *Run* starts, in the main code repo's checkout when there are several, and whether its tab closes when it ends; inherited by child boards, which run it in their own main code repo; each other repo of `repos` may have a `run` of its own), `archived` (`true`: the board, its child boards with it, is retired: out of the side panel and the menus, its folder, key and cards kept as they are; a build from before it just shows the board).
- **`children`** places a board's child boards among its lists. `lists` stays the list of record and the app writes it in the order `children` gives, so a build from before it, which keeps `children` as a key it doesn't know, shows the lists in the same order without the boards. What such a build changes is reconciled when the file is read: a list it added (in `lists`, not in `children`) goes after the list before it in `lists`, an entry for a list it removed is dropped, and a child board folder `children` doesn't name (a new one, or one made by hand) goes at the end. Without the key, the lists come first, then the child boards. An archived child board keeps its entry, so a restore brings it back to its place. A board moved into another (*Move into board…*, *Move out to the top level*) is its folder renamed in one step, child boards and all, so git records each file as renamed, and the auto-commit says `Move board <old folder> → <new folder>`. Its entry leaves the `children` of the board it was in and goes at the end of the new one's; a board with child boards and no `children` yet gets the key written as its flow was shown, the moved board last. Nothing in its card files changes: ids, links and `after:` name cards, not boards.
- **`cards/<ID>.md`**: one card per file, YAML front matter, then the description in Markdown:

  ```markdown
  ---
  id: MB-12
  title: Footsteps on the metal floors
  list: next            # a list id; null for an idea that lives only on the map
  pos: 11264            # its order in a list sorted by hand
  created: 2026-09-20T12:28:50.000Z
  updated: 2026-09-28T02:21:47.658Z
  labels: [audio]
  links: [MB-3, IDEA-40]   # related cards on any board: the map's lines
  after: [MB-9]         # cards of this board to be done before it: a tackle of several works them first
  cover: MB-12/3f2a9c01d4e5b6a7.png   # an image of its folder (in the description or not), on its face on the board
  jira: SPDI-42         # a work project's Jira key
  sessions: [...]       # the sessions started for it (below)
  uid: 0f8e2c1a-5b7d-4e3f-9a6b-2c4d8e1f0a3b   # its own random identifier, never changed
  renumbered: [...]     # the ids a sync took from it (below), and when
  repos: [engine]       # on a board with several code repos, those its work touches; none: all
  ---
  The description.
  ```

  The app writes the keys it knows in a fixed order and leaves out empty ones, so a move is a one-line diff and a file edited by hand comes back unchanged. A key it doesn't know is kept as it is. Every change stamps `updated`, which settles a sync conflict (below). `uid` is written when the card is made and never changes, through a renumber or a move to another board: it is how a sync tells two cards made under one id apart. A card without one (made by hand, or by an older build) gets one the next time the app opens the repo or syncs, without its `updated` stamped, so a new card written by hand may leave it out; one that has it keeps it.
  Each of `sessions:` is one session started for the card: `id`, `kind` (`local`, `local-worktree`, `cloud`; `desktop` from an older build, which opened sessions in the Claude desktop app: its *Resume* opens it in a terminal by the Claude Code id it found), `started`, `cwd` (where it runs), `cards` (every card it was given), `dirs` (the other code repos' folders it was handed), `name`, `agent` (none: Claude Code) and `purpose` (`discuss`, `untangle`; none: a tackle), so it can be resumed. `bases` maps each of its folders to HEAD's sha there when it started: where its [Changes view](tackling.md#a-sessions-changes) starts its commits and its whole branch. An entry from an older build has no `bases`, and any key on an entry the app doesn't know is kept.
- **`cards/<ID>/`**: the card's images, pasted or dropped into its description, each named by a hash of its bytes. The description names them relative to the card file (`![](MB-12/3f2a9c01d4e5b6a7.png)`), so a Claude session reads them at that path, and they go with the card when it moves to another board (archiving leaves them where they are). The app keeps PNG, JPEG, GIF and WebP up to 1 MB each, since an image stays in the history for good: a bigger one is scaled down to WebP until it fits. An image the description names that isn't on this machine yet (not pulled) shows as a placeholder with its path.
- **`map.json`**: the map view's node positions, list backdrops and filters.
- **`theme.json`**: the project's colours (see [Project colours](using.md#project-colours)).
- **`project.json`**: the project's settings: `work` (see [Work mode](work-mode.md)), `board`, the folder of the project's main board (a top-level one: `"board": "game"`; unset or gone, the only top-level board, else the first by title), and `icon`, the project's icon as a `data:image/png;base64,...` URI, 64 px at most a side (see [Project colours](using.md#project-colours)). A key the app doesn't know is kept, and a sync conflict keeps every key either side has, this machine's value where both set one.

## Versioned

The app commits the board repo itself a few seconds after the last change, with a message that says what moved (`Move RS-886: todo → done`, `Add list Later on game`). So nobody commits in a board repo by hand, and a Claude session working a card edits its file and leaves the commit to the app.

## Synced between machines

With a remote, the app pulls (fetch + rebase) at start, every minute, when its window gets focus and on *Sync now* in the project's menu (or *Retry* in the status bar), and pushes a moment after every commit. A conflict is settled without asking where the answer is clear: a card keeps the side edited last (its `updated` stamp), a map keeps every position from both sides, a `board.json` keeps every list, a `theme.json` keeps this machine's. Two machines adding the same picture to a card write the same file (the name is its hash), so that never conflicts; two different images given one name by hand keep this machine's. Anything else (a README both machines edited) stops the sync with the rebase aborted and the repo as it was. A push the remote turns down because it moved on meanwhile goes round again; one it refuses outright (a hook, a protected branch) stops the sync too. A stopped sync shows as ⚠ on the project's row and in the status bar under the project, with what happened, until a sync goes through; a remote out of reach shows only as a muted *offline*, and while all is well neither says anything of it.

Two machines that haven't synced can each make a card under the same id (a new card takes the next number of its board). When both sides added the same card file and their `uid`s differ (or, for cards without one, their `created`), they are two cards: the remote one keeps the id, and this machine's takes the next number free on both sides, as though it had been made under it. Its file and images folder are renamed in this machine's unpushed commits, its `updated` is stamped and the old id recorded under `renumbered`, and the links, `after:` lists and map positions this machine wrote for it follow it. The sidebar says so under the project until *Got it*. A description written here that names the old id isn't changed: it may mean either card, and *Untangle references* on the notice (or on the card's menu) starts a Claude session that sorts those out (see [Untangle a renumbered card](tackling.md#untangle-a-renumbered-card)). A card both sides only *changed* is always one card, under the rule above, whatever the uids say.

## Several code repos

A board's cards may span several code repos: a game and the fork of the engine it runs on, a backend and a frontend. `repos` in `board.json` names them, the main one first:

```json
"codeRepo": "../moon-base",
"repos": [
  { "name": "game", "path": "../moon-base", "about": "the game" },
  { "name": "engine", "path": "../godot", "about": "our fork of the Godot engine, built for the game", "run": { "command": "scons -j8" } }
]
```

`path` is found as `codeRepo` is (below), and `codeRepo` repeats the main one's, so an older build still finds it. An older build changing the shared path in its board settings changes `codeRepo` alone, and this one reads `repos` first: set the main repo's `path` to match. A repo with no name typed is named after its folder, the shared one's or, failing that, this machine's. Child boards inherit the whole list; a board that names its own (`repos` or `codeRepo`) replaces it. A card's `repos:` names those its work touches, all of them when it names none. Board settings write both: *Add a code repo* under *Code repos* gives each repo a name, what it is, its shared path and its path on this machine, and *Make main* picks the one sessions start in. A board left with one repo, named after its folder and with nothing said about it, goes back to a plain `codeRepo`. A repo other than the main one may name its own `run`, which the status bar's *Run* in that repo's box starts in its checkout; the main repo's is the board's `run`, as with one repo, and a `run` on its entry is ignored. A repo's run comes with the list to the child boards that inherit it.

## Per-machine code repo

`codeRepo` in `board.json` is shared and may be relative to the board repo; board settings also take a *Path on this machine* under *Code repos*, kept in the app's own config and never synced, for a repo that lives at another path on the other computer. The nearest board that names one wins, this machine's path before the shared one (used only where its folder exists), and failing all, the project's code folder; the board settings say which is in use and why. Each of several repos has its own *Path on this machine*, the main one's kept where a single repo's is; the project's code folder stands in for the main one only.
