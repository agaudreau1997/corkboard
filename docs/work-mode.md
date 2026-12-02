# Work mode

For a project whose code repos are shared with teammates or clients and whose work Jira tracks: a card id of your board means nothing to them, so no card id goes into the code repo.

*Work mode* in the project's *Project settings…* writes `project.json` (`{ "work": true }`) at the board repo's root, so every machine follows it, and every board of the project counts, new ones included. A card gets a *Jira* field in its drawer (`jira: SPDI-42` in the file).

- **The prompts** then open with the Jira key (or the title), ask the session to name it in every commit message, in the branch name and in the PR title, and forbid writing any card id of the board anywhere in the code repo or its remote (commits, branches, PRs, code, comments), saying outright that this overrides the board repo's `CLAUDE.md`; a card without a key has the session ask for it before its first commit and write it into the card. A cloud prompt carries no card id at all; a local one carries them only in the card file paths and in related cards' ids, which the session needs for the board.
- **A worktree** is named after the key as written (`-w SPDI-42`, branch `worktree-SPDI-42`), or after the title.
- **Copy** offers the *Jira key* in place of the *Commit trailer*, and its *Markdown* names the key or the title alone. The [companion](companion.md)'s *Share* and copy items follow the same rule.
- **Commits**: the card shows the code repo's commits whose message names its key, whole (`SPDI-12` is not found in `SPDI-123`), teammates' included.
- **The guard**: the [companion mod](tackling.md#the-companion-mod) refuses a Bash call of the session that would put a card id of the board into the code repo — a commit message, a branch or tag name, a pull request's title or body — and names the Jira key instead. It reads the session's own calls only, and what it cannot read it lets through. A Jira key with the board's own prefix gets through once a card of the board carries it ([the details](tackling.md#the-companion-mod)).
- **The board guide**: a board repo's `CLAUDE.md` added while work mode is on carries the same rule in place of the trailer one; an existing one is never rewritten.

**Pick a card prefix of the board's own**, not the Jira project's. A board's key comes from its title, so a board named after the client takes the client's Jira prefix (cards `OGC-1`…, Jira keys `OGC-548`…), and then a card id and a Jira key look alike; once the card numbers reach the Jira numbers they can be the same string. The guard copes, by reading the keys set on the cards, but it is better avoided: in a work project the *New board* dialog asks for a different prefix under its *Card key* field, and when the key it would take is the prefix of a Jira key the project's cards already carry, it says so and offers one of the board's own (`OGCB` for `OGC`). The project settings list the boards whose prefix is already their Jira project's while work mode is on; changing an existing board's prefix means renumbering its cards.

Every machine that tackles the project needs a build that knows the flag: an older one ignores it and asks sessions for `Card:` trailers.
