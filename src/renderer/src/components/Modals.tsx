import { useEffect, useRef, useState } from 'react'
import { describeAccount } from '@shared/account'
import { AGENTS, agentOf } from '@shared/agents'
import { savedLists, setListComplete } from '@shared/boardmeta'
import { freezeListColors, listCompletes } from '@shared/cardfile'
import { freeBoardKey, isTicketUrl } from '@shared/project'
import { localRepoKey, repoDefs, repoMeta, repoName, rowName, savedRun } from '@shared/repos'
import { isEmptyTheme } from '@shared/theme'
import type { BoardMeta, BoardRun, ClaudeAccounts, CodeRepoFrom, DiscussIn, ListDef, LoadedBoard, ProjectSettingsPatch, ProjectTheme } from '@shared/types'
import { actions, api, findNode, flatten, oneTabPerProject, projectIdOf, useStore } from '../state'
import { iconFromFile, ProjectMark } from './ProjectMark'
import { SuggestTheme } from './SuggestTheme'
import { ThemeEditor } from './ThemeEditor'

export function Modals() {
  const modal = useStore(s => s.modal)
  useEffect(() => {
    if (!modal) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && actions.setModal(null)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [modal])
  if (!modal) return null
  return (
    <div className="modal-backdrop" onMouseDown={e => e.target === e.currentTarget && actions.setModal(null)}>
      <div className="modal" role="dialog" aria-modal="true">
        {modal.kind === 'newBoard' && <NewBoard parent={modal.parent} />}
        {modal.kind === 'settings' && <Settings path={modal.path} />}
        {modal.kind === 'addProject' && <AddProject />}
        {modal.kind === 'appSettings' && <AppSettings />}
        {modal.kind === 'projectSettings' && <ProjectSettings id={modal.id} />}
        {modal.kind === 'deleteBoard' && <DeleteBoard path={modal.path} />}
        {modal.kind === 'confirm' && (
          <>
            <h2>{modal.title}</h2>
            <p>{modal.body}</p>
            <div className="modal-actions">
              <button className="ghost" onClick={() => actions.setModal(null)}>
                Cancel
              </button>
              {modal.alt && (
                <button
                  onClick={() => {
                    modal.onAlt?.()
                    actions.setModal(null)
                  }}
                >
                  {modal.alt}
                </button>
              )}
              <button
                className="accent"
                autoFocus
                onClick={() => {
                  modal.onConfirm()
                  actions.setModal(null)
                }}
              >
                {modal.confirm}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function deriveKey(title: string): string {
  const words = title.toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter(Boolean)
  return words.length >= 2 ? words.map(w => w[0]).join('').slice(0, 4) : (words[0] ?? '').slice(0, 4)
}

function NewBoard({ parent }: { parent: string }) {
  const tree = useStore(s => s.tree)
  const projects = useStore(s => s.projects)
  const [title, setTitle] = useState('')
  const [key, setKey] = useState('')
  const [keyTouched, setKeyTouched] = useState(false)
  // A parent ending in ':' is a project's top level.
  const atTop = parent.endsWith(':')
  const parentNode = atTop ? undefined : findNode(tree, parent)
  const project = projects.find(p => p.id === parent.slice(0, parent.indexOf(':')))
  // A work board named after the client takes the Jira project's prefix, and then a card id and a
  // Jira key look alike: the key field says so before the board exists, while its key is still free.
  const jira = [...new Set(flatten(project?.boards ?? []).flatMap(b => b.jiraPrefixes))]
  const clashes = !!project?.work && !!key && jira.includes(key)

  const create = async () => {
    if (!title.trim()) return
    try {
      const path = await api.boards.create(parent, title.trim(), (keyTouched ? key : deriveKey(title)) || undefined)
      actions.setModal(null)
      if (!atTop && !useStore.getState().expanded.includes(parent)) actions.toggleExpanded(parent)
      await actions.refreshTree()
      await actions.openBoard(path)
    } catch (error) {
      actions.toast((error as Error).message, 'error')
    }
  }

  return (
    <form
      onSubmit={e => {
        e.preventDefault()
        void create()
      }}
    >
      <h2>
        New board {parentNode ? `inside “${parentNode.title}”` : projects.length > 1 && project ? `in ${project.name}` : ''}
      </h2>
      <label className="field">
        <span>Title</span>
        <input
          autoFocus
          value={title}
          onChange={e => {
            setTitle(e.target.value)
            if (!keyTouched) setKey(deriveKey(e.target.value))
          }}
        />
      </label>
      <label className="field">
        <span>Card key</span>
        <input
          value={key}
          maxLength={8}
          onChange={e => {
            setKeyTouched(true)
            setKey(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))
          }}
        />
        <small className="muted">Cards are numbered {key || 'KEY'}-1, {key || 'KEY'}-2… (made unique in the repo).</small>
        {project?.work && (
          <small className="muted key-hint">
            {clashes ? (
              <>
                {key} is the prefix of this project's Jira keys too, so its card ids would look like Jira keys. Give the
                cards a prefix of their own:{' '}
                <button
                  type="button"
                  className="small"
                  onClick={() => {
                    setKeyTouched(true)
                    setKey(freeBoardKey(key, jira))
                  }}
                >
                  Use {freeBoardKey(key, jira)}
                </button>
              </>
            ) : (
              "A work project: pick a card prefix that differs from the Jira project's, so a card id never looks like a Jira key."
            )}
          </small>
        )}
      </label>
      <p className="muted small">It starts with To do / Doing / Done; change the lists in its settings.</p>
      <div className="modal-actions">
        <button type="button" className="ghost" onClick={() => actions.setModal(null)}>
          Cancel
        </button>
        <button type="submit" className="accent" disabled={!title.trim()}>
          Create board
        </button>
      </div>
    </form>
  )
}

/**
 * The mark of a setting kept in this machine's app config and never synced, the same in every
 * dialog, against the rest that the board repo shares with every machine.
 */
function MachineOnly() {
  return (
    <small className="scope-tag" title="Kept in this app's settings on this computer, never synced">
      this machine only
    </small>
  )
}

/** The line under a board's or a project's heading: what is shared, and what the mark means. */
function SharedLead() {
  return (
    <p className="muted small">
      Saved in the board repo for every machine, except what is marked <MachineOnly />.
    </p>
  )
}

/** Why a board's code repo is the one in use, from the setting the store found it in. */
function codeRepoWhy(from: CodeRepoFrom | undefined): string {
  switch (from) {
    case 'local':
      return "this board's path on this machine"
    case 'shared':
      return "this board's shared path"
    case 'parent-local':
      return "inherited from a parent board's path on this machine"
    case 'parent-shared':
      return "inherited from a parent board's shared path"
    default:
      return "the project's code folder"
  }
}

/** A board's run as the dialog edits it, from what board.json holds, which may be hand-written. */
function runObject(run: unknown): BoardRun {
  const kept = run && typeof run === 'object' ? (run as Record<string, unknown>) : {}
  return { ...kept, command: typeof kept.command === 'string' ? kept.command : '', close: kept.close === true || undefined }
}

/**
 * A code repo as the board settings edit it: its board.json fields and this machine's path, and
 * its run command (the board's `run` for the main one) as edited and as board.json held it.
 */
type RepoRow = { name: string; path: string; about: string; local: string; run?: unknown; runWas?: unknown }

/** The rows of a board's own repos (one empty row when it names none, and inherits or has none). */
function repoRowsOf(board: LoadedBoard, local: Record<string, string>): RepoRow[] {
  const defs = repoDefs(board.meta)
  if (defs) {
    return defs.map((d, i) => ({
      name: d.name,
      path: d.path ?? '',
      about: d.about ?? '',
      local: local[localRepoKey(board.path, d.name, false)] ?? (i === 0 ? (local[board.path] ?? '') : ''),
      run: i === 0 ? board.meta.run : d.run,
      runWas: i === 0 ? board.meta.run : d.run,
    }))
  }
  return [{ name: '', path: board.meta.codeRepo ?? '', about: '', local: local[board.path] ?? '', run: board.meta.run, runWas: board.meta.run }]
}

/**
 * The board's code repos: one, as most boards have, is a shared path and this machine's; several
 * (a game and its engine, a backend and a frontend) each get a name and a word on what they are,
 * which cards and prompts use. The first is the main one, where sessions start.
 */
function RepoFields({
  board,
  rows,
  setRows,
  work,
}: {
  board: LoadedBoard
  rows: RepoRow[]
  setRows: (rows: RepoRow[]) => void
  work: boolean
}) {
  const several = rows.length > 1
  const inherited = !repoDefs(board.meta) && !board.meta.codeRepo && board.codeRepoFrom !== 'local' ? board.repos : undefined
  const set = (i: number, patch: Partial<RepoRow>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const used = (board.repos ?? []).filter(r => r.path)
  return (
    <section className="field-group" aria-labelledby="code-repo-heading">
      <h3 id="code-repo-heading">Code {several ? 'repos' : 'repo'}</h3>
      <p className="muted small">
        Where this board's Claude sessions start, and whose commits{' '}
        {work ? "that name a card's Jira key" : 'with Card: trailers'} show on the cards. Child boards
        inherit {several ? 'them' : 'it'}.
        {several &&
          ' A session starts in the first repo its cards touch and gets the others too; a card says which it touches, all of them by default.'}
      </p>
      {rows.map((row, i) => (
        <div key={i} className={several ? 'repo-def' : undefined} role={several ? 'group' : undefined} aria-label={several ? `Code repo ${i + 1}` : undefined}>
          {several && i === 0 && <p className="repo-def-main muted small">The main repo: sessions start here.</p>}
          {several && (
            <div className="field-grid">
              <label className="field">
                <span>Name</span>
                <input
                  value={row.name}
                  placeholder={rowName({ ...row, name: '' }) || (i === 0 ? 'game' : 'engine')}
                  onChange={e => set(i, { name: e.target.value })}
                />
              </label>
              <label className="field">
                <span>What it is</span>
                <input
                  value={row.about}
                  placeholder={i === 0 ? 'the game' : 'the engine fork the game builds on'}
                  onChange={e => set(i, { about: e.target.value })}
                />
              </label>
            </div>
          )}
          <label className="field">
            <span>Shared path</span>
            <input
              value={row.path}
              placeholder={
                !several && inherited?.[0]?.path ? `${inherited[0].path} (inherited)` : '/path/to/the/repo the cards are about'
              }
              onChange={e => set(i, { path: e.target.value })}
            />
            {i === 0 && (
              <small className="muted">
                In <code>board.json</code>, for every machine; may be relative to the board repo (<code>../godot-shooter</code>).
                Used where that folder exists.
              </small>
            )}
          </label>
          <label className="field">
            <span>
              Path on this machine <MachineOnly />
            </span>
            <div className="input-row">
              <input value={row.local} placeholder="(use the shared path above)" onChange={e => set(i, { local: e.target.value })} />
              <button
                type="button"
                className="small"
                onClick={async () => {
                  const picked = await api.config.pickFolder('The code repo on this machine')
                  if (picked) set(i, { local: picked })
                }}
              >
                Browse…
              </button>
            </div>
            {i === 0 && (
              <small className="muted">For a repo that sits at another path on your other machine; it wins over the shared one.</small>
            )}
          </label>
          {several && (
            <div className="repo-def-actions">
              {i > 0 && (
                <button type="button" className="small" title="Make it the main repo, where sessions start" onClick={() => setRows([row, ...rows.filter((_, j) => j !== i)])}>
                  Make main
                </button>
              )}
              <button type="button" className="small" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                Remove
              </button>
            </div>
          )}
        </div>
      ))}
      <button
        type="button"
        className="small"
        title="For cards whose work spans several repos: a game and its engine, a backend and a frontend"
        onClick={() => setRows([...rows, { name: '', path: '', about: '', local: '' }])}
      >
        Add a code repo
      </button>
      <p className="code-repo-used small">
        {used.length > 1 ? (
          <>
            Uses {used.map((r, i) => (
              <span key={r.name}>
                {i ? ', ' : ''}
                {r.name} at <code>{r.path}</code>
              </span>
            ))}
            {used.length < (board.repos?.length ?? 0) ? '; the others are not on this machine' : ''}
          </>
        ) : board.codeRepo ? (
          <>
            Uses <code>{board.codeRepo}</code>: {codeRepoWhy(board.codeRepoFrom)}
          </>
        ) : (
          'Uses no code repo: neither this board, a parent board nor the project names one that exists here'
        )}
        {used.length <= 1 && board.meta.codeRepo && board.codeRepoFrom !== 'local' && board.codeRepoFrom !== 'shared'
          ? " (this board's shared path isn't on this machine)."
          : '.'}
      </p>
    </section>
  )
}

/**
 * The run commands the code repo panel's Run buttons start: the board's, in the main code repo,
 * which child boards inherit; and with several repos, one for each of the others, in its own.
 */
function RunFields({
  rows,
  setRows,
  inherited,
}: {
  rows: RepoRow[]
  setRows: (rows: RepoRow[]) => void
  /** The parent's run command, for a board that names none of its own. */
  inherited?: string
}) {
  const several = rows.length > 1
  const set = (i: number, patch: Partial<BoardRun>) =>
    setRows(rows.map((r, j) => (j === i ? { ...r, run: { ...runObject(r.run), ...patch } } : r)))
  return (
    <section className="field-group" aria-labelledby="run-heading">
      <h3 id="run-heading">Run</h3>
      <p className="muted small">
        What the code repo panel's Run {several ? 'buttons start' : 'button starts'}, in a terminal tab, in the{' '}
        {several ? 'checkout of each repo' : "main code repo's checkout"} (never a session's worktree): the project, or a
        preview of it. Child boards inherit {several ? 'them' : 'it'}.
      </p>
      {rows.map((row, i) => (
        <div key={i} className={several ? 'repo-def' : undefined} role={several ? 'group' : undefined} aria-label={several ? `Run in code repo ${i + 1}` : undefined}>
          <label className="field">
            <span>{several ? `Command in ${rowName(row) || `repo ${i + 1}`}` : 'Command'}</span>
            <input
              value={runObject(row.run).command}
              placeholder={i === 0 && inherited ? `${inherited} (inherited)` : i === 0 ? 'npm run dev' : '(none)'}
              onChange={e => set(i, { command: e.target.value })}
            />
            {i === 0 && <small className="muted">A command line for the shell of the machine it runs on.</small>}
          </label>
          <div className="field">
            <label className="check">
              <input type="checkbox" checked={!!runObject(row.run).close} onChange={e => set(i, { close: e.target.checked })} />
              Close the tab when it ends
            </label>
            {i === 0 && <small className="muted">Unset, the tab stays once the command ends, so its output can be read.</small>}
          </div>
        </div>
      ))}
    </section>
  )
}

function Settings({ path }: { path: string }) {
  const board = useStore(s => s.boards[path])
  const [meta, setMeta] = useState<BoardMeta | undefined>(board?.meta)
  const savedLocal = useStore(s => s.config?.codeRepos)
  const [repoRows, setRepoRows] = useState<RepoRow[]>(() => (board ? repoRowsOf(board, savedLocal ?? {}) : []))
  const [runInherited] = useState(board?.run && !board.meta.run ? board.run.command : undefined)
  const project = useStore(s => s.projects.find(p => p.id === projectIdOf(path)))
  if (!board || !meta) return <p>Loading…</p>
  const counts = new Map<string, number>()
  for (const card of board.cards) if (card.list && !card.archived) counts.set(card.list, (counts.get(card.list) ?? 0) + 1)

  // A list with no colour of its own shows the colour of its place, so anything that changes the
  // places writes down what each list shows first: the lists keep their colours past the move.
  const setList = (index: number, list: ListDef | null) => {
    const lists = list ? [...meta.lists] : freezeListColors(meta.lists)
    if (list) lists[index] = list
    else lists.splice(index, 1)
    setMeta({ ...meta, lists })
  }
  const moveList = (index: number, by: number) => {
    const lists = freezeListColors(meta.lists)
    const [item] = lists.splice(index, 1)
    lists.splice(Math.max(0, Math.min(lists.length, index + by)), 0, item)
    setMeta({ ...meta, lists })
  }
  const addList = () => {
    let id = 'new-list'
    for (let n = 2; meta.lists.some(l => l.id === id); n++) id = `new-list-${n}`
    setMeta({ ...meta, lists: [...meta.lists, { id, title: 'New list' }] })
  }
  const save = async () => {
    // Each list keeps every key but the ones this dialog edits: a colour or a sort it never shows
    // is not a colour or a sort to drop. A list added here is named from its title as saved.
    const lists = savedLists(meta.lists, board.meta.lists)
    try {
      // The main repo's run is the board's; the others' go on their entries.
      const repos = repoMeta(repoRows.map((row, i) => ({ ...row, run: i ? savedRun(row.run, row.runWas) : undefined })))
      const names = (repos.repos ?? []).map(r => r.name)
      const twice = names.find((n, i) => names.indexOf(n) !== i)
      if (twice) throw new Error(`Two code repos are named ${twice}: each needs a name of its own.`)
      // This machine's paths: the main repo's under the board's key, the others' beside it; those
      // of a repo removed or renamed go.
      const local: Record<string, string> = {}
      repoRows.forEach((row, i) => {
        const name = rowName(row)
        if (row.local.trim() && (name || i === 0)) local[localRepoKey(path, name, i === 0)] = row.local.trim()
      })
      const saved = Object.entries(savedLocal ?? {}).filter(([k]) => k === path || k.startsWith(`${path}#`))
      const changed = [
        ...saved.filter(([k]) => !(k in local)).map(([k]) => [k, null] as const),
        ...Object.entries(local).filter(([k, v]) => savedLocal?.[k] !== v),
      ]
      for (const [k, v] of changed) await api.config.setCodeRepo(k, v)
      if (changed.length) useStore.setState({ config: await api.config.get() })
      await api.boards.updateMeta(path, {
        title: meta.title,
        lists,
        ...repos,
        flow: meta.flow?.doing || meta.flow?.done ? meta.flow : undefined,
        promptNotes: meta.promptNotes || undefined,
        run: repoRows.length ? savedRun(repoRows[0].run, repoRows[0].runWas) : board.meta.run,
      })
      await actions.loadBoard(path)
      await actions.refreshTree()
      actions.setModal(null)
    } catch (error) {
      actions.toast((error as Error).message, 'error')
    }
  }

  return (
    <div className="settings">
      <h2>
        Board settings{' '}
        <span className="modal-scope">
          · {board.meta.title}
          {project ? `, in project ${project.name}` : ''}
        </span>{' '}
        <span className="board-key">{meta.key}</span>
      </h2>
      <SharedLead />
      {project && (
        <div className="field">
          <span>Project</span>
          <div className="theme-pointer">
            <ProjectMark project={project} always />
            <span className="muted">
              {project.name}: its colours ({project.theme ? (project.theme.name ?? 'Custom') : 'Default'}) are every
              board's in it, and its code folder every board's fallback.
            </span>
            <button
              type="button"
              className="small"
              onClick={() => actions.setModal({ kind: 'projectSettings', id: project.id })}
            >
              Project settings…
            </button>
          </div>
        </div>
      )}
      <label className="field">
        <span>Title</span>
        <input value={meta.title} onChange={e => setMeta({ ...meta, title: e.target.value })} />
      </label>
      <RepoFields board={board} rows={repoRows} setRows={setRepoRows} work={!!project?.work} />
      <RunFields rows={repoRows} setRows={setRepoRows} inherited={runInherited} />
      <div className="field-grid">
        <label className="field">
          <span>Tackling moves cards to</span>
          <select
            value={meta.flow?.doing ?? ''}
            onChange={e => setMeta({ ...meta, flow: { ...meta.flow, doing: e.target.value || undefined } })}
          >
            <option value="">(leave them where they are)</option>
            {meta.lists.map(l => (
              <option key={l.id} value={l.id}>
                {l.title}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Claude moves finished cards to</span>
          <select
            value={meta.flow?.done ?? ''}
            onChange={e => setMeta({ ...meta, flow: { ...meta.flow, done: e.target.value || undefined } })}
          >
            <option value="">(nowhere: I move them)</option>
            {meta.lists.map(l => (
              <option key={l.id} value={l.id}>
                {l.title}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="field">
        <span>Prompt notes</span>
        <textarea
          rows={3}
          value={meta.promptNotes ?? ''}
          placeholder="Appended to every tackle prompt, e.g. “Hand each self-contained card to the opus-xhigh agent.”"
          onChange={e => setMeta({ ...meta, promptNotes: e.target.value })}
        />
      </label>
      <div className="field">
        <span>Lists</span>
        <ul className="list-editor">
          {meta.lists.map((list, i) => (
            <li key={list.id} className={list.archived ? 'archived' : ''}>
              <input
                value={list.title}
                onChange={e => setList(i, { ...list, title: e.target.value })}
                aria-label={`List ${i + 1} title`}
              />
              {list.archived ? (
                <button className="small" onClick={() => setList(i, { ...list, archived: undefined })}>
                  Restore
                </button>
              ) : (
                <span className="muted mono small" title="The id cards store; fixed once created">
                  {list.id}
                </span>
              )}
              <label className="list-complete small" title="Moving a card in ticks it complete; moving it out unticks it">
                <input
                  type="checkbox"
                  checked={listCompletes(meta, list.id)}
                  onChange={e => setMeta({ ...meta, lists: setListComplete(meta, list.id, e.target.checked) })}
                />
                complete
              </label>
              <span className="muted small">{counts.get(list.id) ?? 0}</span>
              <button className="icon-button small" disabled={i === 0} onClick={() => moveList(i, -1)} aria-label="Move up">
                ↑
              </button>
              <button
                className="icon-button small"
                disabled={i === meta.lists.length - 1}
                onClick={() => moveList(i, 1)}
                aria-label="Move down"
              >
                ↓
              </button>
              <button
                className="icon-button small"
                disabled={(counts.get(list.id) ?? 0) > 0}
                title={(counts.get(list.id) ?? 0) > 0 ? 'Move its cards out first' : 'Remove list'}
                onClick={() => setList(i, null)}
                aria-label="Remove list"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
        <button className="ghost small" onClick={addList}>
          + Add list
        </button>
      </div>
      <div className="modal-actions">
        <button className="ghost" onClick={() => actions.setModal(null)}>
          Cancel
        </button>
        <button className="accent" onClick={() => void save()}>
          Save
        </button>
      </div>
    </div>
  )
}


/**
 * Adds a board repo as a project. A folder with no board yet (a new or empty one) gets its main
 * board with it, so the dialog asks for that board's title and key once it knows the folder has
 * none; a repo that has boards is added as it is.
 */
function AddProject() {
  const [root, setRoot] = useState('')
  const [name, setName] = useState('')
  const [codeRepo, setCodeRepo] = useState('')
  const [busy, setBusy] = useState(false)
  // Whether the folder typed or picked holds no board yet; undefined until the app has looked.
  const [empty, setEmpty] = useState<{ root: string; empty: boolean }>()
  const [title, setTitle] = useState<string>()
  const [key, setKey] = useState<string>()
  useEffect(() => {
    const folder = root.trim()
    if (!folder) return
    const timer = setTimeout(() => {
      void api.projects.hasBoards(folder).then(has => setEmpty({ root: folder, empty: !has }))
    }, 200)
    return () => clearTimeout(timer)
  }, [root])
  const asksBoard = !!root.trim() && empty?.root === root.trim() && empty.empty
  const folderName = root.split(/[\\/]/).filter(Boolean).at(-1) ?? ''
  const boardTitle = title ?? (name.trim() || folderName)
  const boardKey = key ?? deriveKey(boardTitle)
  const pick = async (title: string, set: (v: string) => void, also?: (v: string) => void) => {
    const folder = await api.projects.pickFolder(title)
    if (folder) {
      set(folder)
      also?.(folder)
    }
  }
  const add = async () => {
    if (!root.trim()) return
    setBusy(true)
    try {
      const id = await actions.addProject({
        boardRoot: root.trim(),
        name: name.trim() || undefined,
        codeRepo: codeRepo.trim() || undefined,
        ...(asksBoard ? { board: { title: boardTitle.trim() || undefined, key: boardKey || undefined } } : {}),
      })
      actions.setModal(null)
      actions.toast(`Added ${name.trim() || id}`)
    } catch (error) {
      actions.toast((error as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      onSubmit={e => {
        e.preventDefault()
        void add()
      }}
    >
      <h2>Add project</h2>
      <p className="muted small">
        A project is one board repo. Pick an existing one (a clone of it on this machine), or an empty or new folder:
        it becomes a git repo for a fresh set of boards.
      </p>
      <label className="field">
        <span>Board repo folder</span>
        <div className="input-row">
          <input autoFocus value={root} placeholder="/path/to/my-board" onChange={e => setRoot(e.target.value)} />
          <button
            type="button"
            className="small"
            onClick={() =>
              void pick('The board repo', setRoot, v => !name && setName(v.split(/[\\/]/).filter(Boolean).at(-1) ?? ''))
            }
          >
            Browse…
          </button>
        </div>
      </label>
      <label className="field">
        <span>
          Name <MachineOnly />
        </span>
        <input value={name} placeholder="(the folder's name)" onChange={e => setName(e.target.value)} />
      </label>
      <label className="field">
        <span>
          Code folder on this machine <MachineOnly />
        </span>
        <div className="input-row">
          <input value={codeRepo} placeholder="/path/to/the/code (optional)" onChange={e => setCodeRepo(e.target.value)} />
          <button type="button" className="small" onClick={() => void pick('The code folder', setCodeRepo)}>
            Browse…
          </button>
        </div>
        <small className="muted">
          Every board's fallback: where its boards' Claude sessions start and their commits are read, unless a board
          names its own.
        </small>
      </label>
      {asksBoard && (
        <section className="field-group" aria-labelledby="main-board-heading">
          <h3 id="main-board-heading">Main board</h3>
          <p className="muted small">
            The folder has no board yet: the project starts with this one, opened by a click on the project. It starts
            with To do / Doing / Done.
          </p>
          <div className="field-grid">
            <label className="field">
              <span>Board title</span>
              <input value={boardTitle} onChange={e => setTitle(e.target.value)} />
            </label>
            <label className="field">
              <span>Card key</span>
              <input
                value={boardKey}
                maxLength={8}
                onChange={e => setKey(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
              />
            </label>
          </div>
          <small className="muted">Cards are numbered {boardKey || 'KEY'}-1, {boardKey || 'KEY'}-2…</small>
        </section>
      )}
      <div className="modal-actions">
        <button type="button" className="ghost" onClick={() => actions.setModal(null)}>
          Cancel
        </button>
        <button type="submit" className="accent" disabled={!root.trim() || busy}>
          Add project
        </button>
      </div>
    </form>
  )
}

/**
 * This machine's settings (app config, never synced): where the drawer's Discuss opens, one board
 * tab per project, desktop
 * notifications, and the program run when a terminal tab changes state. *Try it* runs what is typed, saved or not, so a script can be
 * fixed before it is kept.
 */
/**
 * Who the usual account and the work folder are signed in as, asked of Claude Code when a dialog
 * opens (`claude auth status`, a fraction of a second each); `check` asks again.
 */
function useAccounts(enabled = true): { accounts: ClaudeAccounts | null; check: () => Promise<void>; checking: boolean } {
  const [accounts, setAccounts] = useState<ClaudeAccounts | null>(null)
  const [checking, setChecking] = useState(false)
  const check = async () => {
    setChecking(true)
    try {
      setAccounts(await api.claude.accounts())
    } catch (error) {
      actions.toast((error as Error).message, 'error')
    } finally {
      setChecking(false)
    }
  }
  useEffect(() => {
    if (enabled) void check()
  }, [enabled])
  return { accounts, check, checking }
}

/** The variables that outrank every folder's login, when the app was started with one. */
function OverridesWarning({ names }: { names: string[] }) {
  if (!names.length) return null
  return (
    <small className="danger account-overrides">
      Corkboard was started with {names.join(', ')} set, which Claude Code uses ahead of any folder's login: every
      project, work or not, runs under that one. Unset it where Corkboard is started from to keep the accounts apart.
    </small>
  )
}

/**
 * The agent CLIs as a select's options: each one this machine has, then those it lacks, greyed (one
 * already chosen stays pickable, so a setting made elsewhere still shows). The list is asked for
 * again when the settings open: a program installed meanwhile shows up.
 */
function AgentOptions({ current }: { current?: string }) {
  const agents = useStore(s => s.agents)
  useEffect(() => {
    void actions.refreshAgents(true)
  }, [])
  return (
    <>
      {AGENTS.map(a => {
        const info = agents.find(i => i.id === a.id)
        const installed = info ? info.installed : a.id === 'claude'
        return (
          <option key={a.id} value={a.id} disabled={!installed && a.id !== current}>
            {a.name}
            {info?.version ? ` ${info.version}` : ''}
            {installed ? '' : ' (not installed)'}
          </option>
        )
      })}
    </>
  )
}

function AppSettings() {
  const saved = useStore(s => s.config?.notify)
  const savedOneTab = useStore(oneTabPerProject)
  const [oneTab, setOneTab] = useState(savedOneTab)
  const [desktop, setDesktop] = useState(saved?.desktop !== false)
  const [permission, setPermission] = useState(!!saved?.permission)
  const [command, setCommand] = useState(saved?.command ?? '')
  const [discussIn, setDiscussIn] = useState<DiscussIn>(useStore.getState().config?.discussIn ?? 'terminal')
  const desktopApp = useStore(s => s.desktop)
  const savedWorkDir = useStore(s => s.config?.workClaudeDir ?? '')
  const [workDir, setWorkDir] = useState(savedWorkDir)
  const savedAgent = useStore(s => s.config?.defaultAgent ?? 'claude')
  const [agent, setAgent] = useState(savedAgent)
  const { accounts, check, checking } = useAccounts()
  const [tried, setTried] = useState<{ command: string; error: string | null } | null>(null)
  const [busy, setBusy] = useState(false)
  const tryIt = async () => {
    setBusy(true)
    try {
      setTried({ command, error: await api.config.tryNotify(command) })
    } finally {
      setBusy(false)
    }
  }
  const save = async (): Promise<boolean> => {
    try {
      await actions.setNotify({ desktop, command, permission })
      if (oneTab !== savedOneTab) await actions.setOneTabPerProject(oneTab)
      await actions.setDiscussIn(discussIn)
      if (agent !== savedAgent) await actions.setDefaultAgent(agent === 'claude' ? null : agent)
      if (workDir.trim() !== savedWorkDir) await actions.setWorkClaudeDir(workDir)
      actions.setModal(null)
      return true
    } catch (error) {
      actions.toast((error as Error).message, 'error')
      return false
    }
  }
  // Saves the settings (the folder among them) and signs in, in a terminal tab the dialog would hide.
  const signIn = async () => {
    if (!(await save())) return
    try {
      await api.claude.signIn(workDir.trim())
    } catch (error) {
      actions.toast((error as Error).message, 'error')
    }
  }
  return (
    <form
      onSubmit={e => {
        e.preventDefault()
        void save()
      }}
    >
      <h2>Corkboard settings</h2>
      <p className="muted small">
        The app's own, for every project: kept on this computer, never synced, so each of these is marked{' '}
        <MachineOnly />.
      </p>
      <label className="field">
        <span>
          Agent <MachineOnly />
        </span>
        <select aria-label="Default agent" value={agent} onChange={e => setAgent(e.target.value)}>
          <AgentOptions current={savedAgent} />
        </select>
        <small className="muted">
          The agent CLI the tackle and discuss buttons start, unless a project picks its own (Project settings,{' '}
          <em>Agent</em>). The right-click menus offer every agent found on this machine. Claude desktop, Claude Cloud,
          the companion mod and the work account are Claude Code's.
        </small>
      </label>
      <label className="field">
        <span>
          Discuss opens in <MachineOnly />
        </span>
        <select value={discussIn} onChange={e => setDiscussIn(e.target.value as DiscussIn)}>
          <option value="terminal">Terminal</option>
          <option value="desktop">Claude desktop</option>
        </select>
        <small className="muted">
          Where the card drawer's <em>Discuss</em> starts its conversation; the right-click menus offer both, this one
          first.{' '}
          {desktopApp
            ? 'Claude desktop falls back to a terminal on a machine without it.'
            : "The Claude desktop app isn't found on this machine, so Discuss opens in a terminal whichever is picked."}
        </small>
      </label>
      <label className="field">
        <span>
          Work Claude account <MachineOnly />
        </span>
        <div className="input-row">
          <input
            value={workDir}
            placeholder="(none: every project uses your usual account)"
            spellCheck={false}
            onChange={e => setWorkDir(e.target.value)}
          />
          <button
            type="button"
            className="small"
            aria-label="Choose the work account's folder"
            onClick={async () => {
              const folder = await api.config.pickFolder("The work Claude account's config folder")
              if (folder) setWorkDir(folder)
            }}
          >
            Browse…
          </button>
        </div>
        <small className="muted">
          A Claude Code config folder of its own (<code>CLAUDE_CONFIG_DIR</code>): its login, settings, plugins and{' '}
          <code>CLAUDE.md</code>. Every session of a work-mode project runs under it, its shell tabs too; other projects
          keep your usual account. Sign in to it once with <code>CLAUDE_CONFIG_DIR=&lt;folder&gt; claude auth login</code>.
          Claude desktop can't be told which account to use: a tackle or a discussion opened there runs under whoever is
          signed in to it.
        </small>
      </label>
      <div className="field accounts">
        <small className="account-line" data-account="personal">
          Usual account: {accounts ? describeAccount(accounts.personal) : 'checking…'}
        </small>
        {savedWorkDir && workDir.trim() === savedWorkDir && (
          <small className="account-line" data-account="work">
            Work account: {accounts?.work ? describeAccount(accounts.work) : 'checking…'}
          </small>
        )}
        <div className="account-actions">
          <button type="button" className="small" disabled={!workDir.trim()} onClick={() => void signIn()}>
            Sign in to the work account…
          </button>
          <button type="button" className="small" disabled={checking} onClick={() => void check()}>
            Check again
          </button>
        </div>
        <small className="muted">
          <em>Sign in</em> saves these settings and runs <code>claude auth login</code> for the work folder in a terminal
          tab; <em>Check again</em> once it's done.
        </small>
        <OverridesWarning names={accounts?.overrides ?? []} />
      </div>
      <div className="field">
        <span className="check-row">
          <label className="check">
            <input type="checkbox" checked={oneTab} onChange={e => setOneTab(e.target.checked)} />
            One tab per project
          </label>
          <MachineOnly />
        </span>
        <small className="muted">
          A project's boards share one tab, which shows the board opened last; back and forward step through
          them. Turned on, the tabs open fold into one per project. Off, every board opened gets a tab of its own.
        </small>
      </div>
      <div className="field">
        <span className="check-row">
          <label className="check">
            <input type="checkbox" checked={desktop} onChange={e => setDesktop(e.target.checked)} />
            Desktop notifications
          </label>
          <MachineOnly />
        </span>
        <small className="muted">
          The system's own notification when Claude finishes a turn, or stops on an error, while the window is in the
          background. Clicking it brings Corkboard up on that tab.
        </small>
      </div>
      <div className="field">
        <span className="check-row">
          <label className="check">
            <input type="checkbox" checked={permission} onChange={e => setPermission(e.target.checked)} />
            Tell me when Claude asks for a permission
          </label>
          <MachineOnly />
        </span>
        <small className="muted">
          The tab's badge says it either way. Turned on, a permission ask gets a desktop notification too, and the
          notification program its <code>permission</code> event. Only a session with the companion mod tells it apart.
        </small>
      </div>
      <label className="field">
        <span>
          Notification program <MachineOnly />
        </span>
        <div className="input-row">
          <input
            value={command}
            placeholder="(none)"
            spellCheck={false}
            onChange={e => setCommand(e.target.value)}
          />
          <button
            type="button"
            className="small"
            onClick={async () => {
              const file = await api.config.pickFile('The notification program')
              if (file) setCommand(file)
            }}
          >
            Browse…
          </button>
          <button type="button" className="small" disabled={!command.trim() || busy} onClick={() => void tryIt()}>
            Try it
          </button>
        </div>
        <small className="muted">
          Run every time a terminal tab changes state: a script or program, with no arguments. It gets the event (
          <code>working</code>, <code>waiting</code> for your turn, <code>error</code> when a turn died,{' '}
          <code>permission</code> if chosen above, <code>shell</code> once Claude left, <code>exit</code>), the status before it and the tab's title as arguments, and the lot in <code>CORKBOARD_EVENT</code>,{' '}
          <code>CORKBOARD_PREVIOUS</code>, <code>CORKBOARD_TITLE</code>, <code>CORKBOARD_CARDS</code>,{' '}
          <code>CORKBOARD_CWD</code>, <code>CORKBOARD_TERMINAL</code>, <code>CORKBOARD_KIND</code>,{' '}
          <code>CORKBOARD_RESUMED</code> and <code>CORKBOARD_EXIT_CODE</code>. For a sound, a lamp or a push to
          your phone; leave it empty for none.
        </small>
        {tried && tried.command === command && (
          <small className={tried.error ? 'notify-try danger' : 'notify-try success'}>
            {tried.error ? `It failed: ${tried.error}` : 'It ran (with the event test).'}
          </small>
        )}
      </label>
      <div className="modal-actions">
        <button type="button" className="ghost" onClick={() => actions.setModal(null)}>
          Cancel
        </button>
        <button type="submit" className="accent">
          Save
        </button>
      </div>
    </form>
  )
}

function ProjectSettings({ id }: { id: string }) {
  const project = useStore(s => s.projects.find(p => p.id === id))
  const [name, setName] = useState(project?.name ?? '')
  const [codeRepo, setCodeRepo] = useState(project?.codeRepo ?? '')
  const [theme, setTheme] = useState<ProjectTheme | null>(project?.theme ?? null)
  const [themeEdited, setThemeEdited] = useState(false)
  const [work, setWork] = useState(!!project?.work)
  const [ticketUrl, setTicketUrl] = useState(project?.ticketUrl ?? '')
  const [icon, setIcon] = useState(project?.icon)
  const iconInput = useRef<HTMLInputElement>(null)
  const [mainBoard, setMainBoard] = useState(project?.mainBoard)
  const savedAgent = useStore(s => s.config?.projectAgents?.[id] ?? '')
  const defaultAgent = useStore(s => agentOf(s.config?.defaultAgent))
  const [agent, setAgent] = useState(savedAgent)
  const [suggesting, setSuggesting] = useState(false)
  const { accounts } = useAccounts(work)
  // The window wears the theme as it is edited, and its own again once the settings close. A
  // suggestion on screen shows its own theme instead, and this puts the edited one back after it.
  useEffect(() => {
    if (themeEdited && !suggesting) useStore.setState({ themePreview: { projectId: id, theme } })
  }, [id, theme, themeEdited, suggesting])
  useEffect(() => () => useStore.setState({ themePreview: null }), [])
  if (!project) return <p>That project is gone.</p>
  // The boards whose card prefix is their Jira project's: their card ids look like Jira keys.
  const clashing = flatten(project.boards).filter(b => b.jiraPrefixes.includes(b.key))
  const save = async () => {
    try {
      if (themeEdited) await api.projects.setTheme(id, isEmptyTheme(theme) ? null : theme)
      const patch: ProjectSettingsPatch = {
        ...(work !== project.work ? { work } : {}),
        ...((ticketUrl.trim() || undefined) !== project.ticketUrl ? { ticketUrl: ticketUrl.trim() || null } : {}),
        ...(icon !== project.icon ? { icon: icon ?? null } : {}),
        ...(mainBoard && mainBoard !== project.mainBoard ? { board: mainBoard.slice(mainBoard.indexOf(':') + 1) } : {}),
      }
      if (Object.keys(patch).length) await api.projects.setSettings(id, patch)
      await api.projects.update(id, { name, codeRepo: codeRepo.trim() || null })
      if (agent !== savedAgent) await actions.setProjectAgent(id, agent || null)
      await actions.refreshTree()
      for (const key of Object.keys(useStore.getState().boards)) if (key.startsWith(`${id}:`)) await actions.loadBoard(key)
      actions.setModal(null)
    } catch (error) {
      actions.toast((error as Error).message, 'error')
    }
  }
  // A suggestion reads the code folder the project has on this machine, the saved one: a folder
  // typed into the field above is not there to read until it is saved.
  const repoSaved = !!project.codeRepo && codeRepo.trim() === project.codeRepo
  return (
    <>
      {suggesting && (
        <SuggestTheme
          id={id}
          name={project.name}
          onAccept={(next, nextIcon) => {
            setTheme(next)
            if (nextIcon) setIcon(nextIcon)
            setSuggesting(false)
          }}
          onClose={() => setSuggesting(false)}
        />
      )}
      <form
        hidden={suggesting}
        onSubmit={e => {
          e.preventDefault()
          void save()
        }}
      >
        <h2>
          Project settings <span className="modal-scope">· {project.name}</span>
        </h2>
        <SharedLead />
        <label className="field">
          <span>
            Name <MachineOnly />
          </span>
          <input autoFocus value={name} onChange={e => setName(e.target.value)} />
        </label>
        <div className="field">
          <span>Icon</span>
          <div className="icon-picker">
            <span className="icon-preview">
              <ProjectMark project={{ icon, theme: theme ?? undefined }} always />
            </span>
            <button type="button" className="small" onClick={() => iconInput.current?.click()}>
              {icon ? 'Change image…' : 'Choose an image…'}
            </button>
            <input
              ref={iconInput}
              type="file"
              accept="image/*"
              aria-label="Icon image"
              hidden
              onChange={async e => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (!file) return
                try {
                  setIcon(await iconFromFile(file))
                } catch (error) {
                  actions.toast((error as Error).message, 'error')
                }
              }}
            />
            {icon && (
              <button type="button" className="small" onClick={() => setIcon(undefined)}>
                Clear
              </button>
            )}
          </div>
          <small className="muted">
            Shown in place of the colour swatch wherever the project is named. Scaled down to 64 px and kept in{' '}
            <code>project.json</code>, so every machine shows it.
          </small>
        </div>
        <div className="field">
          <span>Board repo</span>
          <code className="path">{project.root}</code>
        </div>
        <label className="field">
          <span>
            Code folder on this machine <MachineOnly />
          </span>
          <div className="input-row">
            <input value={codeRepo} placeholder="(none)" onChange={e => setCodeRepo(e.target.value)} />
            <button
              type="button"
              className="small"
              onClick={async () => {
                const folder = await api.projects.pickFolder('The code folder')
                if (folder) setCodeRepo(folder)
              }}
            >
              Browse…
            </button>
          </div>
          <small className="muted">
            Every board's fallback: a board's sessions start here unless it, or a parent board, names a code repo of its
            own that exists on this machine (Board settings, <em>Code repo</em>).
          </small>
        </label>
        <label className="field">
          <span>
            Agent <MachineOnly />
          </span>
          <select aria-label="Project agent" value={agent} onChange={e => setAgent(e.target.value)}>
            <option value="">The app's default ({defaultAgent.name})</option>
            <AgentOptions current={savedAgent} />
          </select>
          <small className="muted">
            The agent CLI this project's tackle and discuss buttons start. This machine's choice, not the board repo's:
            another machine may not have the agent.
          </small>
        </label>
        {project.boards.length > 0 && (
          <label className="field">
            <span>Main board</span>
            <select value={mainBoard} onChange={e => setMainBoard(e.target.value)}>
              {project.boards.filter(b => !b.archived).map(b => (
                <option key={b.path} value={b.path}>
                  {b.title}
                </option>
              ))}
            </select>
            <small className="muted">
              The board a click on the project opens, one of its top-level boards; its child boards and the others are
              listed under the project. It can't be deleted or moved to another project while it is the main one.
            </small>
          </label>
        )}
        <div className="field">
          <label className="check">
            <input type="checkbox" checked={work} onChange={e => setWork(e.target.checked)} />
            Work mode
          </label>
          <small className="muted">
            For code repos shared with teammates or clients, where Jira tracks the work. Every session of every board of
            the project keeps the board's card ids out of the code repo (commits, branches, PRs, code) and names the
            card's Jira key instead; a card shows the commits that name its key. Kept in <code>project.json</code> in the
            board repo, so every machine follows it, as long as it runs a build that knows the flag.
          </small>
          {work && (
            <small className="muted account-line" data-account="project">
              {!accounts
                ? 'Sessions run under: checking…'
                : accounts.work
                  ? `Sessions run under the work account: ${describeAccount(accounts.work)}${accounts.work.loggedIn ? '' : ' (sign in from Corkboard settings)'}`
                  : `Sessions run under your usual account: ${describeAccount(accounts.personal)}. Set a work Claude account in Corkboard settings to keep them apart.`}
            </small>
          )}
          {work && accounts && <OverridesWarning names={accounts.overrides} />}
          {work && clashing.length > 0 && (
            <small className="muted key-hint">
              The card prefix of {clashing.map(b => `${b.title} (${b.key})`).join(', ')} is also the prefix of{' '}
              {clashing.length > 1 ? 'their' : 'its'} cards' Jira keys, so a card id looks like a Jira key. Sessions
              tell them apart by the keys set on the cards, but a new board is better off with a prefix of its own;
              changing an existing board's prefix means renumbering its cards.
            </small>
          )}
        </div>
        {work && (
          <label className="field">
            <span>Jira ticket URL</span>
            <input
              value={ticketUrl}
              placeholder="https://example.atlassian.net/browse/<ticket>"
              spellCheck={false}
              onChange={e => setTicketUrl(e.target.value)}
            />
            {ticketUrl.trim() && !isTicketUrl(ticketUrl) && (
              <small className="muted key-hint">An http:// or https:// address; anything else is dropped on save.</small>
            )}
            <small className="muted">
              Where a card's Jira key opens: <code>&lt;ticket&gt;</code> is replaced by the key, or the key is added at the
              end. A card with a key then gets an <em>Open</em> button by its Jira field and an <em>Open Jira ticket</em>{' '}
              menu item. Kept in <code>project.json</code>.
            </small>
          </label>
        )}
        <ThemeEditor
          theme={theme}
          onChange={next => {
            setTheme(next)
            setThemeEdited(true)
          }}
        />
        <div className="field">
          <div>
            <button type="button" className="small" disabled={!repoSaved} onClick={() => setSuggesting(true)}>
              Suggest from the code repo…
            </button>
          </div>
          <small className="muted">
            A Claude session reads the code folder for the colours and the logo the project already uses — CSS
            variables, a theme file, a favicon, the README's images — and proposes a theme and an icon. Nothing is
            written until you accept it.
            {!project.codeRepo
              ? ' It needs the code folder above, saved.'
              : !repoSaved
                ? ' Save the code folder above first.'
                : ''}
          </small>
        </div>
        <div className="modal-actions">
          <button type="button" className="ghost" onClick={() => actions.setModal(null)}>
            Cancel
          </button>
          <button type="submit" className="accent">
            Save
          </button>
        </div>
      </form>
    </>
  )
}

/** A board with cards goes only once its name has been typed: it takes its child boards with it. */
function DeleteBoard({ path }: { path: string }) {
  const node = useStore(s => findNode(s.tree, path))
  const [typed, setTyped] = useState('')
  if (!node) return <p>That board is gone.</p>
  const count = (n: typeof node): { cards: number; boards: number } =>
    n.children.reduce(
      (acc, child) => {
        const c = count(child)
        return { cards: acc.cards + c.cards, boards: acc.boards + 1 + c.boards }
      },
      { cards: n.cardCount, boards: 0 },
    )
  const { cards, boards } = count(node)
  const remove = async () => {
    try {
      await api.boards.remove(path, true)
      actions.closeTab(path)
      actions.setModal(null)
      actions.toast(`Deleted ${node.title}`)
    } catch (error) {
      actions.toast((error as Error).message, 'error')
    }
  }
  return (
    <form
      onSubmit={e => {
        e.preventDefault()
        if (typed === node.title) void remove()
      }}
    >
      <h2>Delete “{node.title}”?</h2>
      <p>
        Its {cards} card{cards === 1 ? '' : 's'}
        {boards ? ` and ${boards} child board${boards === 1 ? '' : 's'}` : ''} leave the board repo. They stay in its git
        history, so a <code>git revert</code> of the commit brings them back.
      </p>
      <label className="field">
        <span>Type the board's name to confirm</span>
        <input autoFocus value={typed} placeholder={node.title} onChange={e => setTyped(e.target.value)} />
      </label>
      <div className="modal-actions">
        <button type="button" className="ghost" onClick={() => actions.setModal(null)}>
          Cancel
        </button>
        <button type="submit" className="accent danger-fill" disabled={typed !== node.title}>
          Delete board
        </button>
      </div>
    </form>
  )
}
