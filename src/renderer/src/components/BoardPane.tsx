import { type CSSProperties, useEffect, useMemo, useRef } from 'react'
import { cardMatcher } from '@shared/search'
import { actions, findNode, projectIdOf, useStore, type ViewMode, NONE } from '../state'
import { ProjectMark } from './ProjectMark'
import { KanbanView } from './KanbanView'
import { MapView } from './MapView'
import { TableView } from './TableView'
import { discussItems, linkItems, tackleAllItems } from '../menus'
import { openContextMenu } from './ContextMenu'
import { RepoPanel } from './RepoPanel'
import { BoardCrumbs } from './BoardCrumbs'

const VIEWS: { id: ViewMode; label: string }[] = [
  { id: 'board', label: 'Board' },
  { id: 'map', label: 'Map' },
  { id: 'table', label: 'Table' },
]

export function BoardPane({ path }: { path: string }) {
  const board = useStore(s => s.boards[path])
  const view = useStore(s => s.tabs.find(t => t.path === path)?.view ?? 'board')
  const selected = useStore(s => s.selected[path] ?? NONE)
  const repoRows = useStore(s => (s.repo?.path === path ? s.repo.statuses.length : 0))
  const project = useStore(s => s.projects.find(p => p.id === projectIdOf(path)))
  // Archived, itself or with a parent board: only the table shows it, under a banner.
  const node = useStore(s => findNode(s.tree, path))
  const archived = !!node?.archived
  const filter = useStore(s => s.filters[path] ?? '')
  const filterInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'f') return
      // Shells use Ctrl+F for "cursor forward"; leave it to the terminal.
      if (useStore.getState().modal || (e.target as Element | null)?.closest?.('.session-view')) return
      e.preventDefault()
      filterInput.current?.focus()
      filterInput.current?.select()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const matches = useMemo(() => cardMatcher(filter), [filter])

  if (!board) return <div className="empty-state">Loading board…</div>

  return (
    <section
      className={`board-pane${repoRows ? ' has-repo' : ''}`}
      style={repoRows ? ({ '--repo-rows': repoRows } as CSSProperties) : undefined}
    >
      <header className="board-head">
        <BoardCrumbs path={path} title={board.meta.title} />
        <span className="board-key">{board.meta.key}</span>
        <div className="segmented" role="tablist" aria-label="View">
          {VIEWS.map(v => (
            <button
              key={v.id}
              role="tab"
              aria-selected={view === v.id}
              className={view === v.id ? 'on' : ''}
              disabled={archived && v.id !== 'table'}
              title={archived && v.id !== 'table' ? 'An archived board opens in the table only' : undefined}
              onClick={() => actions.setView(path, v.id)}
            >
              {v.label}
            </button>
          ))}
        </div>
        <input
          ref={filterInput}
          className="filter"
          type="search"
          placeholder="Filter cards (Ctrl+F)"
          value={filter}
          onChange={e => actions.setFilter(path, e.target.value)}
        />
        <div className="spacer" />
        {selected.length > 0 && (
          <div className="selection-bar">
            <span>{selected.length} selected</span>
            {/* One card is tackled, discussed or linked from its own menu; these are for several. */}
            {selected.length > 1 && (
              <>
                <button
                  className="accent"
                  onClick={e => {
                    const r = e.currentTarget.getBoundingClientRect()
                    openContextMenu(
                      { clientX: r.left, clientY: r.bottom + 4, preventDefault() {}, stopPropagation() {} },
                      tackleAllItems(board, selected),
                    )
                  }}
                >
                  Tackle ▾
                </button>
                <button
                  onClick={e => {
                    const r = e.currentTarget.getBoundingClientRect()
                    openContextMenu(
                      { clientX: r.left, clientY: r.bottom + 4, preventDefault() {}, stopPropagation() {} },
                      discussItems(board, selected),
                    )
                  }}
                >
                  Discuss ▾
                </button>
                <button
                  onClick={e => {
                    const r = e.currentTarget.getBoundingClientRect()
                    openContextMenu(
                      { clientX: r.left, clientY: r.bottom + 4, preventDefault() {}, stopPropagation() {} },
                      linkItems(board, selected),
                    )
                  }}
                >
                  Link ▾
                </button>
              </>
            )}
            <button className="ghost" onClick={() => actions.clearSelection(path)}>
              Clear
            </button>
          </div>
        )}
        {/* Both scopes one click away, each named: the project's carries its mark. */}
        <div className="head-settings">
          {project && (
            <button
              className="ghost"
              title={`${project.name}: its name, code folder, main board, work mode, icon and colours`}
              onClick={() => void actions.openSettings('project', { project: project.id, board: path })}
            >
              <ProjectMark project={project} always />
              Project <span className="head-word">settings</span>
            </button>
          )}
          <button
            className="ghost"
            title={`${board.meta.title}: its lists, code repo and prompt notes`}
            onClick={() => void actions.openSettings('board', { board: path })}
          >
            Board <span className="head-word">settings</span>
          </button>
        </div>
      </header>
      {archived && <ArchivedBanner path={path} self={!!node?.archivedSelf} />}
      {view === 'board' && !archived && <KanbanView board={board} matches={matches} />}
      {view === 'map' && !archived && <MapView board={board} matches={matches} />}
      {(view === 'table' || archived) && <TableView key={String(archived)} board={board} matches={matches} archivedBoard={archived} />}
      <RepoPanel path={path} repos={board.repos} />
    </section>
  )
}

/**
 * Says an archived board is archived, and restores it. A child board archived with its parent
 * names the parent instead: the restore is the parent's.
 */
function ArchivedBanner({ path, self }: { path: string; self: boolean }) {
  const parent = useStore(s => {
    if (self) return undefined
    const nodes = []
    for (let at = path; at.includes('/'); ) {
      at = at.slice(0, at.lastIndexOf('/'))
      nodes.push(findNode(s.tree, at))
    }
    return nodes.find(n => n?.archivedSelf)
  })
  return (
    <div className="archived-banner" role="status">
      <strong>Archived</strong>
      {self ? (
        <>
          <span className="muted">Out of its parent's flow and the menus, and on the project's Archive page; its cards are as they were left.</span>
          <button onClick={() => void actions.archiveBoard(path, false)}>Restore</button>
        </>
      ) : (
        <span className="muted">With {parent ? `“${parent.title}”` : 'its parent board'}: restoring that one brings this one back.</span>
      )}
    </div>
  )
}
