import { useEffect, useState, type MouseEvent } from 'react'
import { freeBoardKey } from '@shared/project'
import { actions, api, findNode, flatten, type TackleAsk, useStore } from '../state'
import { SettingsWindow } from './SettingsWindow'

export function Modals() {
  const modal = useStore(s => s.modal)
  useEffect(() => {
    if (!modal) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && actions.setModal(null)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [modal])
  if (!modal) return null
  const close = (e: MouseEvent) => e.target === e.currentTarget && actions.setModal(null)
  // The settings are a window of their own, nav and all, over the same backdrop.
  if (modal.kind === 'settings') {
    return (
      <div className="modal-backdrop" onMouseDown={close}>
        <SettingsWindow
          key={`${modal.project ?? ''}|${modal.board ?? ''}`}
          section={modal.section}
          project={modal.project}
          board={modal.board}
        />
      </div>
    )
  }
  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <div className="modal" role="dialog" aria-modal="true">
        {modal.kind === 'newBoard' && <NewBoard parent={modal.parent} />}
        {modal.kind === 'addProject' && <AddProject />}
        {modal.kind === 'deleteBoard' && <DeleteBoard path={modal.path} />}
        {modal.kind === 'tackle' && <TackleConfirm ask={modal} onStart={modal.onStart} onTrust={modal.onTrust} />}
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

/**
 * The confirmation of a tackle of several cards: the sessions it starts, each one's cards in their
 * do-after order; the cards that wait on one left out; and, while the session's account hasn't
 * trusted a folder it is handed (the board repo, most often), *Trust it*, which opens Claude there
 * for the question to be answered once, and starts nothing.
 */
function TackleConfirm({ ask, onStart, onTrust }: { ask: TackleAsk; onStart: () => void; onTrust: () => void }) {
  const one = ask.untrusted.length === 1
  return (
    <div className="tackle-confirm">
      <h2>
        {ask.title} <span className="modal-scope">· {ask.sub}</span>
      </h2>
      <p>{ask.lead}</p>
      <ol className="tackle-sessions">
        {ask.sessions.map((session, i) => (
          <li key={i}>
            <span className="tackle-session">{session.label}</span>
            <span className="tackle-cards">
              {session.cards.map((c, j) => (
                <span key={c.id} className="tackle-card">
                  {j > 0 && <span className="tackle-then">→</span>}
                  <span className="tackle-id">{c.id}</span> {c.title}
                </span>
              ))}
            </span>
          </li>
        ))}
      </ol>
      {ask.note && <p className="small">{ask.note}</p>}
      {ask.waits.length > 0 && (
        <div className="tackle-notice tackle-waits">
          {ask.waits.map(w => (
            <div key={w.id}>
              <strong>{w.id}</strong> waits on {w.needs.join(', ')}, not done yet and not in this tackle.
            </div>
          ))}
          <div className="muted">The sessions start all the same if you go ahead.</div>
        </div>
      )}
      {ask.untrusted.length > 0 && (
        <div className="tackle-notice tackle-trust">
          <div>
            <strong>{one ? 'A folder' : `${ask.untrusted.length} folders`} the session is handed {one ? "isn't" : "aren't"} trusted by {ask.account} yet:</strong>{' '}
            {ask.untrusted.join(', ')}. Claude Code asks about {one ? 'it' : 'them'} in every session. Trust {one ? 'it' : 'them'} once: Claude
            opens in {one ? 'the folder' : 'each folder'}, in a terminal tab; accept its question there, type /exit, then tackle again.
          </div>
          <button
            onClick={() => {
              onTrust()
              actions.setModal(null)
            }}
          >
            {one ? 'Trust it' : 'Trust them'}
          </button>
        </div>
      )}
      <div className="modal-actions">
        <button className="ghost" onClick={() => actions.setModal(null)}>
          Cancel
        </button>
        <button
          className="accent"
          autoFocus
          onClick={() => {
            onStart()
            actions.setModal(null)
          }}
        >
          {ask.start}
        </button>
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
 * The mark of a setting kept in this machine's app config and never synced, as the settings window
 * marks its rows, against the rest that the board repo shares with every machine.
 */
function MachineOnly() {
  return (
    <small className="where machine" title="Kept in this app's settings on this computer, never synced">
      this machine
    </small>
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
