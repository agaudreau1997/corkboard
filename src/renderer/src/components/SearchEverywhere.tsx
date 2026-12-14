// Search everywhere: the field at the top of the side panel (a button on its rail) and Ctrl+K open
// it over the window. One query finds cards, boards and sessions of every project, and the app's
// actions; the matching and ranking are `findEverywhere` (src/shared/everywhere.ts), and this
// builds what it searches from the store and the card index, and opens what is picked.
//
// The cards come from main's card index (`boards.index`), read when it opens: the window only has
// the boards it has shown, and main has every one. Its results are a listbox the field drives,
// so the focus never leaves the field: the arrows move, Enter opens, Escape closes.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AGENTS } from '@shared/agents'
import type { CardIndexEntry } from '@shared/api'
import { isDivider } from '@shared/cardfile'
import { findEverywhere, type FindItem, type FindKind } from '@shared/everywhere'
import { inOrder } from '@shared/sideorder'
import { sessionProject } from '@shared/sessions'
import { projectTab } from '@shared/tabs'
import type { BoardNode, ProjectNode } from '@shared/types'
import { actions, agentInstalled, api, findNode, flatten, projectIdOf, sessionsInOrder, useStore, type ViewMode } from '../state'
import { showFilesTab, togglePicker } from '../files'
import { Icon } from './Icon'
import { sessionState } from './SessionView'
import { APP_NAV, BOARD_NAV, PROJECT_NAV } from './SettingsWindow'

type Result = FindItem & { key: string; icon: ReactNode; run: () => void }

const GROUP_TITLES: Record<FindKind, string> = { card: 'Cards', board: 'Boards', session: 'Sessions', action: 'Actions' }

/** The overlay, while it is open. */
export function SearchEverywhere() {
  const open = useStore(s => s.searchOpen)
  return open ? <SearchPalette /> : null
}

function SearchPalette() {
  const [query, setQuery] = useState('')
  const [at, setAt] = useState(0)
  const [index, setIndex] = useState<CardIndexEntry[]>([])
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    void api.boards.index().then(setIndex)
  }, [])
  const items = useSearchItems(index)
  const groups = useMemo(() => findEverywhere(items, query), [items, query])
  const flat = groups.flatMap(g => g.items)
  const current = flat[Math.min(at, flat.length - 1)]

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [at, query])

  const close = () => actions.openSearch(false)
  const open = (result: Result | undefined) => {
    if (!result) return
    close()
    result.run()
  }

  return (
    <div className="search-scrim" onMouseDown={e => e.target === e.currentTarget && close()}>
      <div className="search-palette" role="dialog" aria-label="Search everywhere">
        <div className="search-input">
          <Icon name="search" />
          <input
            autoFocus
            role="combobox"
            aria-expanded
            aria-controls="search-results"
            aria-activedescendant={current ? `search-${current.key}` : undefined}
            aria-label="Search cards, boards, sessions and actions"
            placeholder="Search cards, boards, sessions and actions"
            spellCheck={false}
            value={query}
            onChange={e => {
              setQuery(e.target.value)
              setAt(0)
            }}
            onKeyDown={e => {
              // Kept here: the window's own keys (Escape on a board, Ctrl+F) would act behind it.
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                const step = e.key === 'ArrowDown' ? 1 : -1
                setAt(i => (flat.length ? (Math.min(i, flat.length - 1) + step + flat.length) % flat.length : 0))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                open(current)
              } else if (e.key === 'Escape') {
                close()
              } else return
              e.stopPropagation()
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="search-results" id="search-results" role="listbox" aria-label="Results" ref={list}>
          {groups.map(group => (
            <div key={group.kind} role="group" aria-label={GROUP_TITLES[group.kind]} className={`search-group search-${group.kind}s`}>
              <div className="search-group-title" aria-hidden>
                {GROUP_TITLES[group.kind]}
              </div>
              {group.items.map(result => {
                const selected = result === current
                return (
                  <div
                    key={result.key}
                    id={`search-${result.key}`}
                    role="option"
                    aria-selected={selected}
                    className={`search-result${selected ? ' selected' : ''}${result.archived ? ' archived' : ''}`}
                    onMouseMove={() => !selected && setAt(flat.indexOf(result))}
                    onClick={() => open(result)}
                  >
                    <span className="search-icon">{result.icon}</span>
                    <span className="search-label">{result.label}</span>
                    {result.archived && <span className="search-archived">archived</span>}
                    {result.where && <span className="search-where">{result.where}</span>}
                  </div>
                )
              })}
            </div>
          ))}
          {!flat.length && <p className="search-none">Nothing matches.</p>}
        </div>
        <div className="search-foot">
          <span>↑↓ to move</span>
          <span>Enter to open</span>
          <span>
            <code>is:archived</code> for archived cards
          </span>
          <span>Every project</span>
        </div>
      </div>
    </div>
  )
}

/** What search everywhere looks through: every project's cards, boards and sessions, and the actions. */
function useSearchItems(index: CardIndexEntry[]): Result[] {
  const projects = useStore(s => s.projects)
  const order = useStore(s => s.config?.order?.projects)
  const tree = useStore(s => s.tree)
  const recent = useStore(s => s.recent)
  const terminals = useStore(s => s.terminals)
  const config = useStore(s => s.config)
  const statuses = useStore(s => s.terminalStatus)
  const exited = useStore(s => s.exited)
  const attention = useStore(s => s.attention)
  const activeTab = useStore(s => s.activeTab)
  const tabs = useStore(s => s.tabs)
  const boardsFront = useStore(s => s.mode === 'boards')
  const collapsed = useStore(s => s.sidebarCollapsed)
  // Which agents this machine has: their *Update* actions.
  const agents = useStore(s => s.agents)

  return useMemo(() => {
    const ordered = inOrder(projects, p => p.id, order)
    const projectOf = (key: string) => projects.find(p => p.id === projectIdOf(key))
    const items: Result[] = []

    for (const entry of index) {
      if (isDivider(entry)) continue
      const node = findNode(tree, entry.boardPath)
      const listTitle = entry.list === null ? 'map only' : (node?.lists.find(l => l.id === entry.list)?.title ?? entry.list)
      items.push({
        kind: 'card',
        key: `card-${entry.boardPath}-${entry.id}`,
        label: entry.title,
        codes: [entry.id, entry.jira ?? ''],
        where: [projectOf(entry.boardPath)?.name, entry.boardTitle, listTitle].filter(Boolean).join(' › '),
        archived: entry.archived,
        recent: entry.updated ? Date.parse(entry.updated) || undefined : undefined,
        icon: <span className="search-id">{entry.id}</span>,
        run: () => void openCardAnywhere(entry.boardPath, entry.id),
      })
    }

    for (const project of ordered) {
      for (const board of flatten(project.boards)) {
        const seen = recent.indexOf(board.path)
        items.push({
          kind: 'board',
          key: `board-${board.path}`,
          label: board.title,
          codes: [board.key],
          where: boardWhere(project, board),
          archived: board.archived,
          recent: seen < 0 ? undefined : -seen,
          icon: <Icon name="board" />,
          run: () => void actions.openBoard(board.path),
        })
      }
    }

    for (const info of sessionsInOrder({ terminals, projects, config })) {
      const project = projects.find(p => p.id === sessionProject(info))
      const state = sessionState(statuses[info.id], exited[info.id], attention.includes(info.id))
      items.push({
        kind: 'session',
        key: `session-${info.id}`,
        label: info.title,
        codes: info.cardIds ?? [],
        where: `${project?.name ?? 'No project'} · ${state.label}`,
        icon: <i className={`term-status ${state.kind}${state.attention ? ' attention' : ''}`} aria-hidden />,
        run: () => actions.showSession(info.id),
      })
    }

    items.push(...actionItems(ordered, activeTab, tabs, tree, boardsFront, collapsed))
    return items
  }, [index, projects, order, tree, recent, terminals, config, statuses, exited, attention, activeTab, tabs, boardsFront, collapsed, agents])
}

/** A board's project, and the boards that hold it. */
function boardWhere(project: ProjectNode, board: BoardNode): string {
  const above: string[] = []
  for (let at = board.path; at.includes('/'); ) {
    at = at.slice(0, at.lastIndexOf('/'))
    const parent = findNode(project.boards, at)
    if (parent) above.unshift(parent.title)
  }
  return [project.name, ...above].join(' › ')
}

/**
 * A card of any project: its board comes to the front in its project's tab (or its project's own
 * window), the card open over it.
 */
async function openCardAnywhere(boardPath: string, id: string) {
  await actions.showCard(boardPath, id)
}

const action = (key: string, label: string, icon: ReactNode, run: () => void, more: Partial<FindItem> = {}): Result => ({
  kind: 'action',
  key: `action-${key}`,
  label,
  icon,
  run,
  ...more,
})

/**
 * The app's actions, for the project in front (its tab's, else the first) and the board in front;
 * the same as the menus and buttons that do them.
 */
function actionItems(
  projects: ProjectNode[],
  activeTab: string | null,
  tabs: { path: string; view: ViewMode }[],
  tree: BoardNode[],
  boardsFront: boolean,
  collapsed: boolean,
): Result[] {
  const project = (activeTab && projects.find(p => p.id === projectIdOf(activeTab))) || projects[0]
  const board = activeTab ? findNode(tree, activeTab) : undefined
  const view = tabs.find(t => t.path === activeTab)?.view
  const out: Result[] = []
  if (project) {
    out.push(
      action('new-board', 'New board…', <Icon name="plus" />, () => actions.setModal({ kind: 'newBoard', parent: `${project.id}:` }), {
        where: project.name,
      }),
      action(
        'new-terminal',
        'New terminal',
        <Icon name="terminal" />,
        () => void actions.newTerminal(projectTab(useStore.getState().tabs, project.id)?.path ?? project.mainBoard),
        { where: `a shell in ${project.name}'s code folder`, words: ['shell'] },
      ),
    )
  }
  if (project) {
    out.push(
      action('open-file', 'Open a file…', <Icon name="file" />, () => togglePicker('files'), { where: 'Ctrl+P', words: ['files', 'code', 'editor'] }),
      action('find-in-files', 'Find in files…', <Icon name="search" />, () => togglePicker('grep'), { where: 'Ctrl+Shift+F', words: ['grep', 'text', 'code'] }),
      action('files', 'Show the files', <Icon name="file" />, () => showFilesTab(project.id, 'files'), { where: `${project.name}'s code repo`, words: ['editor', 'code', 'tab'] }),
      action('history', 'Show the history', <Icon name="branch" />, () => showFilesTab(project.id, 'history'), {
        where: `${project.name}'s code repo`,
        words: ['commits', 'log', 'git', 'branch'],
      }),
    )
  }
  if (board) {
    const views: ViewMode[] = board.archived ? ['table'] : ['board', 'map', 'table']
    for (const v of views) {
      if (v === view && boardsFront) continue
      out.push(action(`view-${v}`, `Show the ${v}`, <Icon name="board" />, () => void actions.openBoard(board.path, v), { where: board.title, words: ['view'] }))
    }
  }
  if (project) {
    out.push(
      action('archive', 'Show the archive', <Icon name="archive" />, () => void actions.showArchive(project.id), {
        where: `${project.name}'s settings`,
        words: ['archived', 'restore'],
      }),
    )
  }
  out.push(
    action(
      'fold',
      collapsed ? 'Unfold the side panel' : 'Fold the side panel',
      <Icon name="sidebar" />,
      () => useStore.setState({ sidebarCollapsed: !collapsed }),
      { words: ['collapse', 'expand', 'sidebar', 'rail'] },
    ),
    action('add-project', 'Add project…', <Icon name="plus" />, () => actions.setModal({ kind: 'addProject' }), { where: 'a board repo' }),
  )
  const settings = ['settings', 'preferences', 'options']
  for (const n of APP_NAV) {
    out.push(action(`app-${n.section}`, `Corkboard settings › ${n.label}`, <Icon name="gear" />, () => void actions.openSettings(n.section), { where: 'this machine', words: settings }))
  }
  if (project) {
    // The archive is offered above, as Show the archive.
    for (const n of PROJECT_NAV.filter(n => n.section !== 'archive')) {
      out.push(
        action(`project-${n.section}`, `Project settings › ${n.label}`, <Icon name="gear" />, () => void actions.openSettings(n.section, { project: project.id }), {
          where: project.name,
          words: settings,
        }),
      )
    }
  }
  if (board && !board.archived) {
    for (const n of BOARD_NAV) {
      out.push(
        action(`board-${n.section}`, `Board settings › ${n.label}`, <Icon name="gear" />, () => void actions.openSettings(n.section, { board: board.path }), {
          where: board.title,
          words: settings,
        }),
      )
    }
  }
  for (const agent of AGENTS) {
    if (!agent.update || !agentInstalled(agent.id)) continue
    out.push(
      action(`update-${agent.id}`, `Update ${agent.name}`, <Icon name="refresh" />, () => void actions.updateAgent(agent.id), {
        where: 'in a terminal; Settings › Agents has its version',
        words: ['upgrade', 'agent'],
      }),
    )
  }
  return out
}
