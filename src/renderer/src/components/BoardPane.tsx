import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react'
import { cardMatcher } from '@shared/search'
import { actions, projectIdOf, useStore, type ViewMode, NONE } from '../state'
import { ProjectMark } from './ProjectMark'
import { KanbanView } from './KanbanView'
import { MapView } from './MapView'
import { TableView } from './TableView'
import { discussItems, linkItems, tackleAllItems } from '../menus'
import { openContextMenu } from './ContextMenu'
import { RepoPanel } from './RepoPanel'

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
  const [filter, setFilter] = useState('')
  const filterInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'f') return
      // Shells use Ctrl+F for "cursor forward"; leave it to the terminal.
      if (useStore.getState().modal || (e.target as Element | null)?.closest?.('.terminal-panel')) return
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
        <h2>{board.meta.title}</h2>
        <span className="board-key">{board.meta.key}</span>
        <div className="segmented" role="tablist" aria-label="View">
          {VIEWS.map(v => (
            <button
              key={v.id}
              role="tab"
              aria-selected={view === v.id}
              className={view === v.id ? 'on' : ''}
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
          onChange={e => setFilter(e.target.value)}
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
              onClick={() => actions.setModal({ kind: 'projectSettings', id: project.id })}
            >
              <ProjectMark project={project} always />
              Project <span className="head-word">settings</span>
            </button>
          )}
          <button
            className="ghost"
            title={`${board.meta.title}: its lists, code repo and prompt notes`}
            onClick={() => actions.setModal({ kind: 'settings', path })}
          >
            Board <span className="head-word">settings</span>
          </button>
        </div>
      </header>
      {view === 'board' && <KanbanView board={board} matches={matches} />}
      {view === 'map' && <MapView board={board} matches={matches} />}
      {view === 'table' && <TableView board={board} matches={matches} />}
      <RepoPanel path={path} repos={board.repos} run={board.run} />
    </section>
  )
}
