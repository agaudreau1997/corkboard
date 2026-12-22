# Work mode

For a project whose code repos are shared with teammates or clients and whose work Jira tracks: a card id of your board means nothing to them, so no card id goes into the code repo.

*Work mode* in the project's settings (*Project settings…* in its menu, then *Work mode*) writes `project.json` (`{ "work": true }`) at the board repo's root, so every machine follows it, and every board of the project counts, new ones included. A card gets a *Jira* field in its properties (`jira: SPDI-42` in the file), and its key beside its id at the top of the open card.

- **The prompts** then open with the Jira key (or the title), ask the session to name it in every commit message, in the branch name and in the PR title, and forbid writing any card id of the board anywhere in the code repo or its remote (commits, branches, PRs, code, comments), saying outright that this overrides the board repo's `CLAUDE.md`; a card without a key has the session ask for it before its first commit and write it into the card. A session that has to fix a [known test failure](tackling.md#the-prompt) in its branch names that card's Jira key too, and asks for one when it has none. A cloud prompt carries no card id at all; a local one carries them only in the card file paths and in related cards' ids, which the session needs for the board.
- **A worktree** is named after the key as written (`-w SPDI-42`, branch `worktree-SPDI-42`), or after the title.
- **Copy** offers the *Jira key* in place of the *Commit trailer*, and its *Markdown* names the key or the title alone. The [companion](companion.md)'s *Share* and copy items follow the same rule.
- **Commits**: the card shows the code repo's (every one of a board's [several](board-repo.md#several-code-repos)) commits whose message names its key, whole (`SPDI-12` is not found in `SPDI-123`), teammates' included.
- **The guard**: the [companion mod](tackling.md#the-companion-mod) refuses a Bash call of the session that would put a card id of the board into the code repo — a commit message, a branch or tag name, a pull request's title or body — and names the Jira key instead. It reads the session's own calls only, and what it cannot read it lets through. A Jira key with the board's own prefix gets through once a card of the board carries it ([the details](tackling.md#the-companion-mod)).
- **The Jira issue**: a *Jira ticket URL* in the project's *Work mode* settings (`"ticketUrl"` in `project.json`), such as `https://example.atlassian.net/browse/<ticket>`, gives a card with a key an *Open* button by its *Jira* field and an *Open Jira ticket* item in its right-click menu, which open the issue in the browser. `<ticket>` is replaced by the key; without it the key goes at the end, so a pasted `…/browse/` works too. Only an `http(s)://` address is kept, and a `jira:` that isn't a key (`N/A`, `NONE`) gets no link. Outside work mode the URL stays in the file and does nothing.
- **The board guide**: a board repo's `CLAUDE.md` added while work mode is on carries the same rule in place of the trailer one; an existing one is never rewritten.

## A work Claude account

A work project's sessions can run under a Claude account of their own while every other project keeps your usual one. Claude Code has no account switcher: an account is a config folder (its login, settings, plugins, `CLAUDE.md`, `.claude.json` and transcripts), picked with `CLAUDE_CONFIG_DIR`. *Claude Code, work account* under *Accounts* on the settings' *Agents* page takes that folder, kept on this machine (paths and logins are per machine, and the board repo is shared). With it set, every `claude` the app starts for a work project gets `CLAUDE_CONFIG_DIR=<that folder>`: a tackle, a discussion, an untangle, a cloud session, the theme suggestion, and the board's shell tabs, so a `claude` typed there matches. Other projects, and every project while the field is empty, get nothing of the sort, and `~/.claude` (or whatever the app was started with) stays theirs. The terminals are login shells, so a shell profile that sets `CLAUDE_CONFIG_DIR` itself would win over it.

A session is only known to the folder it started in: a resume looks for its transcript in both folders and opens it under the one that holds it, so a session from before the setting (or before the project's work mode) still opens.

The Claude desktop app can't be told which account to use: a prompt copied into it runs under whoever is signed in to it.

A new folder starts empty: no global `CLAUDE.md` (and any rule kept there, such as keeping card ids out of work repos), no plugins, no permissions, no user MCP servers. Set it up once:

- Sign in: *Sign in…* beside the field saves the settings and runs `claude auth login` for the folder in a terminal tab (by hand: `CLAUDE_CONFIG_DIR=~/.claude-work claude auth login`).
- Its `CLAUDE.md`: one line, `@~/.claude/CLAUDE.md`, imports your usual one; or give it its own.
- Install the plugins and add the MCP servers it needs, with the same variable set.
- Don't symlink `.claude.json` or the credentials from your usual folder: they hold the account.

The *Agents* page says who each account is signed in as (`claude auth status`): the usual one and the work folder's, with *Check again* once a sign-in is done. A work project's *Work mode* settings name the account its sessions run under, so a wrong login shows before a tackle. A tackle, discussion, untangle or resume in a terminal under a work folder that isn't signed in starts nothing (Claude would stop at its login screen) and offers the sign-in instead.

An `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` or `CLAUDE_CODE_OAUTH_TOKEN` in the app's own environment outranks a folder's login, and then both kinds of project use that one: the settings warn when Corkboard was started with one, and leave it be.

**Pick a card prefix of the board's own**, not the Jira project's. A board's key comes from its title, so a board named after the client takes the client's Jira prefix (cards `OGC-1`…, Jira keys `OGC-548`…), and then a card id and a Jira key look alike; once the card numbers reach the Jira numbers they can be the same string. The guard copes, by reading the keys set on the cards, but it is better avoided: in a work project the *New board* dialog asks for a different prefix under its *Card key* field, and when the key it would take is the prefix of a Jira key the project's cards already carry, it says so and offers one of the board's own (`OGCB` for `OGC`). The project's *Work mode* settings list the boards whose prefix is already their Jira project's while work mode is on; changing an existing board's prefix means renumbering its cards.

Every machine that tackles the project needs a build that knows the flag: an older one ignores it and asks sessions for `Card:` trailers.
