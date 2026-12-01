# Using Corkboard

Everything the window does, without Claude: projects, boards, cards, the three views, the menus and the updates. Handing cards to Claude Code is in [Tackling with Claude](tackling.md); the files behind it all are in [The board repo](board-repo.md).

## Projects

The side panel's top level is projects: each is one board repo, with its own sync and a code folder on this machine (*Project settings…* in its menu) that its boards' sessions start in unless a board names its own. The `+` beside the *Corkboard* title adds a project: it takes an existing board repo (a clone of it) or an empty or new folder, which becomes a git repo with a README and a `CLAUDE.md` describing the card format (for Claude sessions and anyone editing cards by hand). A folder with no board yet gets the project's main board with it: the dialog asks for its title (the project's name to start with) and card key, and it starts with the default lists, as *New board…* makes them. A board repo without a `CLAUDE.md` gets an offer of one under its boards, never the file unasked; after *No thanks* the project's menu still has *Add a CLAUDE.md*. Removing a project only takes it off the list.

Every project has a main board, and its row in the side panel is the way in: a click on the project opens it, and only the arrow beside the name folds the project (a board's arrow folds its child boards the same way). The main board has no row of its own: its child boards and the project's other top-level boards are listed under the project, and its menu is the project's *Main board*. It is the board `project.json` names, else the project's only top-level board, else the first by title; *Main board* in *Project settings…* picks another. It can't be deleted or moved to another project while it is the main one: its menu says so, until another is picked. A board moves to another project with its child boards and card ids (*Move to project* in its menu, refused when a key is taken there).

Projects are listed in the order they were added and boards by title, until you drag them: the `⣿` that shows at the left of a row on hover moves a project among the projects, or a board among the boards listed with it (moving one elsewhere is *Move to project*). The order is this machine's, kept in Corkboard's own config rather than the board repo, so it is never a commit; a board it doesn't know yet (new, or pulled in) goes after the ordered ones, by title. The project's default main board stays the first by title, whatever the order, so every machine opens the same one.

The button at the right of the side panel's header folds it to a narrow rail, and back: folded, it shows only a mark per project (its icon, else its swatch; its name in the tooltip), and a click on one opens the project's main board, as its row does. To see the boards, unfold it again. The window remembers which it was, as it remembers the panel's width.

Settings come at three levels, each named for what it changes: *Corkboard settings* behind the gear in the side panel's header, beside `+` (the app's own, on this machine: where Discuss opens, notifications; folded to its rail, the panel keeps the gear under its button), *Project settings…* in a project's menu and *Board settings…* in a board's. A board's header has the last two side by side, *Project settings* carrying the project's swatch (or its icon); on a narrow window they shorten to *Project* and *Board*, and on a narrower one still (a card open beside a small window) they leave the header altogether, with the board key and then the board title, so the views and the filter keep their room; the side panel's menus still have both dialogs. Each dialog's heading says whose it is ("Board settings · Moon base, in project Game"). What the board repo shares with every machine is unmarked; what is kept on this machine only (a project's name and code folder, a board's code repo path on this machine, where Discuss opens, the notifications) carries a *this machine only* mark. A board's settings start with its project, its colours and a *Project settings…* button, and keep its code repo under one heading: the shared path, this machine's path, and the path in use with why (this board's path on this machine or its shared one, a parent board's, or the project's code folder, which every board falls back on). Its *Lists* rename, reorder, add, remove and restore the board’s lists, and change nothing else they hold: a list keeps its colour (written down when a list moves there, as a header drag writes it) and its *Sort cards by* through a save.
A project whose code repos are shared with teammates or clients can keep its card ids to itself: see [Work mode](work-mode.md).

## Project colours

![The board in the Cork colours](images/colours.png)

A project can wear colours of its own, so a glance at the window says which one is in front. *Project settings…* in its menu (also in a board's header and its *Board settings…*) offers themes to start from (*Cork*, the icon's; *Moss*, *Tide*, *Plum*, *Ember*; *Paper*, a light one) and a picker per colour (background, cards, text, borders, accent, links, success, danger); the window shows them as you pick, and the side panel and the tabs carry each themed project's swatch. A terminal keeps the colours of the project it was opened for, whichever board is in front, and its tab carries that project's swatch; *claude update* and a shell opened with no board keep the app's. They live in `theme.json` at the root of the board repo, so every machine shows them, and an edit there, by hand or by a Claude session, shows at once. A change of colours (another project's tab, an edit on disk) crossfades the whole window, terminals included, in a fifth of a second; picks in the settings, and a system set to reduce motion, swap at once. A colour left unset is mixed from the others; `"tokens": { "--panel": "#16161d" }` pins any of the stylesheet's shades exactly, to match a design system.

A project can have an icon instead of its swatch: *Icon* in its *Project settings…* takes an image, scaled down to 64 px, and shows it wherever the swatch was (the side panel, the tabs, the terminal tabs, the board's header and its settings); *Clear* brings the swatch back. It is kept in `project.json`, so every machine shows it.

Both can come from the project's code repo instead of being picked: *Suggest from the code repo…*, under the colours in *Project settings…*, runs a headless Claude session in the code folder, which looks for the colours and the logo the project already uses — CSS variables, a theme or design-token file, a favicon, the README's images — and proposes a theme and an icon. The settings make way for it while it reads (it can take a minute), then show what came back, with the window already wearing the colours: *Accept* writes `theme.json` and the icon in `project.json`, *Cancel* leaves the project as it was. The image it names is read from the code repo and scaled down like a picked one (a PNG, JPEG, GIF, WebP or ICO file, no larger than 2 MB; an SVG the window cannot read is no use). It needs the project's code folder, saved, on this machine; without one the button is off. An answer that is late, missing or in no shape to read is said so in the dialog, and nothing is written.

## Boards and cards

Each board is a folder with a `board.json`; a board folder can hold child boards, so boards nest like folders. A project has one tab, named for the project and the board it shows: opening another of its boards puts that board in the tab, in the view (board, map, table) it was last shown in. *One tab per project* in Corkboard settings (on unless turned off, kept on this machine) turned off gives every board you open a tab of its own; turned on again, a project's tabs fold into one, on the board most recently in front. Drag a tab sideways to move it among the others; let go outside the bar to leave it where it was. `+` (or right-click → *New board inside…*) creates a board. Mouse buttons 4 and 5 go back and forward through the boards and views you have shown, as in a browser, from one board to the one before in a project's tab too (a closed tab is passed over; the history lasts while the app runs). *Delete board…* removes an empty board (archived cards don't count) at once and one with cards (and child boards) once its name is typed; all of it stays in the repo's git history.

Cards are Markdown files (`cards/<ID>.md`: YAML front matter, then the description), so a move is a one-line diff and a Claude session can move a card by editing `list:`. The app watches the folder, so that move shows up on screen at once. It commits the board repo itself and keeps it in sync between machines: see [The board repo](board-repo.md).

*Due* in a card's drawer, beside *List* and *Complete*, sets its due date (`due: 2026-11-02`) and × clears it; a time written there by hand stays until the date is changed. The card's face shows it as ⏰, in the danger colour once the day is past and the card isn't done (complete, or in the board's done list).

*Do after*, under the drawer's linked cards, names the cards of the same board to be done before this one (`after: [MB-9]`): pick one by id or title (a card that waits on this one isn't offered, since the order would loop), × takes it out, and one already done says so. A card waiting on cards that aren't done shows ⧗ and their number on its face. A tackle of several cards follows the order (see [Tackling](tackling.md#tackle)).

A link in a card's description opens in the browser; the app's window never leaves the boards for a page, and a link that isn't a web page (a relative path, `file:`) does nothing.

Paste an image (a screenshot from the clipboard) into a card's description while editing it, or drop image files on it, and the app saves it beside the card (`cards/<ID>/`) and puts `![](…)` where the cursor is; dropped on the description while it shows, it goes at the end. One over 1 MB is scaled down to fit first, and the app says so. Under *Cover* the drawer offers a card's images: the one picked shows across the top of the card on the board (cropped to 140 px tall; the map and the table leave it out), and *None* takes it off. *Add an image…* there picks an image file and makes it the cover without putting it in the description, saved beside the card and scaled down like a pasted one.

## Three views of the same cards

A click on a card in any of them opens its drawer; click the id at the drawer's top left to copy it.

### Board

![The board view](images/board.png)

Lists as columns, drag and drop. Ctrl-click a card to add it to the selection or take it out; Shift-click selects every card from the last one Ctrl- or Shift-clicked (or the card open in the drawer, when the selection starts) to this one, as the board shows them: lists left to right, each top to bottom in its sort, the filter applied, collapsed lists and dividers left out (the table runs down its rows as sorted; on the map, Shift-click toggles one card as Ctrl does). Dragging one card of a selection moves the whole selection, dropped together in board order (a card archived, deleted or moved to another board leaves the selection, wherever that was done; one picked in the table with *Show archived* stays); dragging a card raises a tray at the bottom with *Map only (idea)* and *Archive* drop zones. Drag the empty background to pan, with momentum; a list taller than the board runs on under the terminal panel and scrolls inside the board, and every list keeps room for its scrollbar, so its cards keep their width when it starts scrolling. *+ Add a list* at the end; drag a list by its header to reorder the lists (each keeps its colour), double-click a list's header (anywhere but its ⋯ button) to rename it. Double-click a card to edit its title in place on the card (Enter saves, Shift+Enter starts a line, Escape cancels); the card takes a darker fill while it is edited, as the *+ Add a card* field has. A list over 60 cards shows the first 60 until you ask. A card titled with a run of dashes (`---`) is a divider: a line across its list, drawn in a grab area a little taller than it (a hover fills it) to drag it or right-click it by; a sorted list keeps it in place and sorts the cards on each side of it.

### Map

![The map view](images/map.png)

A free canvas: cards are nodes, `links` are the lines between them, and an order (`after:`) is a dashed arrow from the card to do first to the card that waits on it, drawn in place of a link between the same two cards; selected and deleted, an arrow takes the order away. Every list has a backdrop its cards sit on, dragged by its header (its cards come along) and resized from its corners; a backdrop grows to hold every card of its list, even one dropped outside it or added from elsewhere (only *Fit to its cards* shrinks it); dropping a card on another list's backdrop moves it to that list. Right-click a backdrop for *Automatically lay out* (its cards in columns inside it), *Fit to its cards*, *Add a card here*.

Double-click opens a title input for a new card (in the backdrop under it, else an idea with no list); dragging a card's dot onto another card links them, onto empty space opens the input for a new card linked from it; Escape or an empty title adds nothing. Ctrl+Z undoes what was done on the map (moves, resizes, the layouts, hiding a list, links made or deleted, a card dropped on another list), Ctrl+Shift+Z or Ctrl+Y redoes it, while the app runs; a card or a position changed elsewhere since is left as it is, and a card made there stays (archive it). Positions and backdrops are kept in `map.json`.

### Table

Sortable, archived cards on request.

## Right-click menus

- **Card**: open; tackle (in Claude desktop, a terminal, a worktree, Claude Cloud; or the selection); discuss; move to another list or to a list of another board (the card keeps its id, so its commits and links still find it); move to top / bottom; link to a card on any board; copy the id, title, `Card:` trailer (the Jira key, in a work project), Markdown, file path, or the tackle or discuss prompt (to paste into a Claude session of your own); select; mark complete; duplicate; open the file; archive.
- **List** (or its `⋯`): add a card; rename; tackle all (Claude desktop together or one per card, a terminal session, terminals in parallel with a worktree each, one cloud session, or one per card); discuss / triage; select all cards; *Sort cards by* last update (a card that changes or lands in the list goes to the top; the default for the board's done list), age, number or title, kept in `board.json` and applied as cards change, or *Manual* for drag-and-drop order (the default for every other list); move left / right; move the list and its cards to another board; collapse; copy as a Markdown checklist; archive its cards; archive the list (restore it in the board settings).
- **Board** (side panel): open in a view, new board inside, settings, a terminal in its code repo, copy its key, delete (empty boards only).
- **Side panel** (its header, or the space below the projects): *Add project…*, as the `+` beside the title.
- **Terminal**: copy the selection, paste, select all. The keys: Ctrl+C copies while text is selected (without a selection it interrupts, as ever, and a copy clears the selection, so a second press interrupts), Ctrl+Shift+C copies, Ctrl+Shift+V pastes, and on Windows Ctrl+V pastes too (elsewhere it goes to the program: Claude Code pastes an image on it). Ctrl+click (Cmd+click on macOS) opens a link in the browser: a URL printed as text, or a link Claude Code writes; a plain click still selects.

## Updates

The side panel's foot shows the Corkboard version running; click it for its release notes. An installed Corkboard looks for a newer published release when it starts and every four hours, and what it does with one depends on how it was installed:

- **Windows installer** (the Setup exe): downloads it in the background and installs it silently at the next quit, or at once with *Restart to update*.
- **AppImage**: downloads the new one and replaces the file where it lies (`~/.local/lib/corkboard/Corkboard.AppImage` after `npm run install-launcher:appimage`), at the next quit or on *Restart to update*.
- **rpm**: downloads the new rpm and installs it with dnf behind a password prompt, at the next quit or on *Restart to update*, so dnf still tracks the package.
- **Mac app** in `/Applications` or `~/Applications`: downloads the new zip and swaps the app for it, at the next quit or on *Restart to update*. A copy run from the disk image, or from wherever macOS put a downloaded app it hasn't been moved out of, doesn't look: it can't be replaced there.
- **Portable exe**: can't update itself. The side panel says *Corkboard <version> is out*, and *Download* opens the release page.

*Restart to update* asks first when terminals are running (restarting stops them, and the Claude sessions in them, which resume from their cards), then commits and pushes the board repos as a quit does, and only then installs. A development build, a copy run from `dist/linux-unpacked`, `dist/win-unpacked` or `dist/mac*`, and the end-to-end test never look. The first copy with the updater (0.1.3; the 0.1.2 rpm clashes with other Electron apps) is installed by hand: `sudo dnf install ./corkboard-<version>.x86_64.rpm`, the Setup exe, or the AppImage. The exes are unsigned, so SmartScreen warns about the first download, not about the updates the app installs; the same goes for macOS and the Mac app, which isn't notarized. The first Mac release with the updater is installed by hand from its dmg.

## Importing from Trello

`scripts/import-trello.mts` turns the raw JSON the Trello connector returns (one folder per board) into board folders; its `PLAN` maps Trello boards to folders and keys.

```bash
node scripts/import-trello.mts <export dir> <board repo>
```
