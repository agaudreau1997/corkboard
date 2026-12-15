// The tab bar: a stack of rows, so a project's board and its sessions are one click apart and every
// session is in sight whichever one is in front. Each project with a session in the bar has a row
// of its own: its board's tab first, then a tab per session of it, then **+**, a blank terminal in
// its code folder. The sessions of no project (a shell opened from no board, `claude update`)
// share a row under those. The projects with no session need no row: their tabs sit together on
// the last one. The rows follow the side panel's order of projects (`sessionRows`); each row's
// sessions start right after its own board's tab, not under a longer project name of another row.
//
// A project's Files tab (its code repo's files in an editor, FilesView.tsx, or the History of its
// branch, HistoryView.tsx) sits right after its board's tab, once opened (Ctrl+P with no session in
// front, the tab's menu, or the status bar's branch picker); a project with one open has a row of
// its own, as one with a session does.
//
// The tab that is lit fills the main area, a board, a Files tab or a session, and only one is: Ctrl+` goes
// between the board and the session shown last (`activeTab`, `activeTerminal`). Every running
// session has a tab, in the order opened unless dragged along its row; closing one hides it while a
// program runs in it (the side panel brings it back), and ends an idle shell (`closeTabAction`); a
// middle click ends the session, asking first (`requestCloseTerminal`). At the end of the last row,
// *n waiting for you* counts the sessions waiting for the person and shows the next one. A tab dragged out onto the main area moves its project, or its session, into a
// window of its own; a session's tab leaves the bar until that window closes, and a project's
// board is then a click on its row's first button away (or on its row in the side panel).
//
// Each row wears its own project's colours, whichever project the window is painted in: the row
// of the sessions of no project and the last row, of several projects, the app's own; on that one
// each tab wears its project's (`useOwnColours`).

import { useEffect, useMemo, useRef } from 'react'
import type { TabRow } from '@shared/agenttabs'
import { foldName, nameTooltip } from '@shared/sessioncards'
import { projectTab } from '@shared/tabs'
import type { ProjectNode, PtyInfo } from '@shared/types'
import { closeFilesTab, fileKey, projectOwner, showFilesTab } from '../files'
import { useOwnColours } from '../theme'
import { actions, findNode, projectIdOf, sessionInFront, sessionRows, useStore, waitingSessions, type Tab } from '../state'
import { useWheelSideways } from '../wheelSideways'
import { openContextMenu, type MenuItem } from './ContextMenu'
import { Icon } from './Icon'
import { ProjectMark } from './ProjectMark'
import { AgentMark, sessionKind, sessionMenu, sessionState } from './SessionView'
import { projectMenu } from './Sidebar'
import { TabStrip, useTabDrag } from './TabStrip'

/** The main area, which takes a tab dragged out of the bar. */
const workspace = () => document.querySelector<HTMLElement>('.workspace')

/** Says while a project's tab is dragged over the main area, for it to show where the drop lands. */
const overWorkspace = (over: boolean) => useStore.getState().tabDragOut !== over && useStore.setState({ tabDragOut: over })

export function TabBar() {
  // As text, so the bar is drawn again only when a row changes.
  const key = useStore(s => JSON.stringify(sessionRows(s)))
  const rows = useMemo(() => JSON.parse(key) as TabRow[], [key])
  const tabs = useStore(s => s.tabs)
  const rest = tabs.filter(t => !rows.some(r => r.project === projectIdOf(t.path)))
  // With every project's tab on a row of its own, the bar ends on the last of those; an empty bar
  // keeps its one row, and its height.
  const lastRow = rest.length > 0 || !rows.length
  return (
    <div className="tabbar">
      {rows.map((row, i) => (
        <SessionsRow key={row.project ?? ''} row={row} last={!lastRow && i === rows.length - 1} />
      ))}
      {lastRow && <ProjectsRow tabs={rest} />}
    </div>
  )
}

/**
 * A row of sessions: a project's, with its board first, its sessions' tabs and **+**; or that of
 * the sessions of no project, under a label. `last` ends it with *n waiting for you*.
 */
function SessionsRow({ row, last }: { row: TabRow; last: boolean }) {
  const project = useStore(s => s.projects.find(p => p.id === row.project))
  const tab = useStore(s => (row.project ? projectTab(s.tabs, row.project) : undefined))
  const lit = useStore(s => s.mode === 'boards' && !!tab && s.activeTab === tab.path)
  const terminals = useStore(s => s.terminals)
  const front = useStore(sessionInFront)
  const head = useRef<HTMLDivElement>(null)
  const strip = useRef<HTMLDivElement>(null)
  useWheelSideways(strip)
  const name = project?.name ?? 'Other sessions'
  const colours = useOwnColours(project?.id)
  return (
    <div className={`tab-row${project ? '' : ' other'}`} role="group" aria-label={name} data-project={project?.id} style={colours}>
      <div className="tab-head" role={project ? 'tablist' : undefined} aria-label={project ? `${name}: board` : undefined} ref={head}>
        {tab ? (
          // A strip of one: it has nowhere to go along the bar, but still drags out to a window.
          <TabStrip
            ids={[tab.path]}
            bar={head}
            onReorder={() => {}}
            outside={workspace}
            onOverOutside={overWorkspace}
            onDropOut={path => actions.popOutProject(projectIdOf(path))}
          >
            <ProjectTab tab={tab} active={lit} />
          </TabStrip>
        ) : project ? (
          <BoardButton project={project} />
        ) : (
          <span className="tab-row-label">{name}</span>
        )}
        {project && <FilesTab project={project} />}
      </div>
      <div className="tab-row-tabs">
        <div className="tab-strip" role="tablist" aria-label={project ? `${name}: sessions` : name} ref={strip}>
          <TabStrip
            ids={row.sessions}
            bar={strip}
            onReorder={actions.reorderSessionTabs}
            outside={workspace}
            onDropOut={id => actions.popOutTerminal(id)}
          >
            {row.sessions.map(id => {
              const info = terminals.find(t => t.id === id)
              return info ? <SessionTab key={id} info={info} active={id === front} /> : null
            })}
          </TabStrip>
        </div>
        {project && (
          <button
            className="agent-new"
            aria-label={`New terminal in ${name}`}
            title={`A new terminal, in the code folder of ${name}`}
            // The code repo of the board in the project's tab, else the main board's.
            onClick={() => void actions.newTerminal(tab?.path ?? project.mainBoard)}
          >
            <Icon name="plus" />
          </button>
        )}
        {last && <WaitingForYou />}
      </div>
    </div>
  )
}

/**
 * The last row: the tabs of the projects with no session in the bar, dragged sideways among
 * themselves, then *n waiting for you*.
 */
function ProjectsRow({ tabs }: { tabs: Tab[] }) {
  const front = useStore(s => (s.mode === 'boards' ? s.activeTab : null))
  const strip = useRef<HTMLDivElement>(null)
  useWheelSideways(strip)
  const colours = useOwnColours(undefined)
  return (
    <div className="tab-row projects" style={colours}>
      <div className="tab-strip" role="tablist" aria-label="Projects" ref={strip}>
        <TabStrip
          ids={tabs.map(t => t.path)}
          bar={strip}
          onReorder={actions.reorderTabs}
          outside={workspace}
          onOverOutside={overWorkspace}
          onDropOut={path => actions.popOutProject(projectIdOf(path))}
        >
          {tabs.map(tab => (
            <ProjectTab key={tab.path} tab={tab} active={tab.path === front} own />
          ))}
        </TabStrip>
      </div>
      <WaitingForYou />
    </div>
  )
}

/** A session's tab: its status, its agent and kind, its title folded short. Its row names its project. */
function SessionTab({ info, active }: { info: PtyInfo; active: boolean }) {
  const status = useStore(s => s.terminalStatus[info.id])
  const exitCode = useStore(s => s.exited[info.id])
  const attention = useStore(s => s.attention.includes(info.id))
  const drag = useTabDrag(info.id)
  const state = sessionState(status, exitCode, attention)
  const kind = sessionKind(info)
  const menu: MenuItem[] = [{ label: 'Close the tab', onSelect: () => void actions.closeSessionTab(info.id) }, 'separator', ...sessionMenu(info)]
  // Brought to the front (started, picked in the side panel, next in line), its tab comes into
  // sight: a row with more tabs than fit scrolls (sideways, the wheel too), and the lit one may be past either end. Only its
  // own strip is scrolled, sideways.
  const tab = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const strip = tab.current?.parentElement
    if (!active || !tab.current || !strip) return
    const own = tab.current.getBoundingClientRect()
    const box = strip.getBoundingClientRect()
    if (own.left < box.left) strip.scrollLeft -= box.left - own.left
    else if (own.right > box.right) strip.scrollLeft += own.right - box.right
  }, [active])
  return (
    <div
      ref={node => {
        tab.current = node
        drag.ref(node)
      }}
      style={drag.style}
      {...drag.listeners}
      role="tab"
      aria-selected={active}
      className={`agent-tab${active ? ' active' : ''}${exitCode !== undefined ? ' exited' : ''}${state.kind === 'finished' || state.attention ? ' attention' : ''}`}
      data-session={info.id}
      title={[nameTooltip(info.title, info.cardIds), kind?.label, state.label].filter(Boolean).join('\n')}
      onClick={() => actions.showSession(info.id)}
      // A middle click ends the session, asking first (the × only hides a running one). Otherwise
      // the press would start autoscroll, and the release on Linux would paste the selection.
      onMouseDown={e => e.button === 1 && e.preventDefault()}
      onMouseUp={e => e.button === 1 && e.preventDefault()}
      onAuxClick={e => {
        if (e.button !== 1) return
        e.preventDefault()
        void actions.requestCloseTerminal(info.id, true)
      }}
      onContextMenu={e => openContextMenu(e, menu)}
    >
      <i className={`term-status ${state.kind}${state.attention ? ' attention' : ''}`} role="img" aria-label={state.label} />
      <AgentMark info={info} />
      {kind && (
        <i className={`term-kind ${info.kind}`} role="img" aria-label={kind.label}>
          {kind.glyph}
        </i>
      )}
      <span className="tab-title">{foldName(info.title)}</span>
      <button
        className="tab-close"
        aria-label="Close tab"
        title="Hides the tab while a program runs in it; ends an idle shell"
        // Not a drag of the tab: the press stays the button's.
        onPointerDown={e => e.stopPropagation()}
        onClick={e => {
          e.stopPropagation()
          void actions.closeSessionTab(info.id)
        }}
      >
        ×
      </button>
    </div>
  )
}

/**
 * A project's Files tab, while it is open: its code repo's files in an editor. Closing it asks
 * first about files with unsaved edits.
 */
function FilesTab({ project }: { project: ProjectNode }) {
  const open = useStore(s => s.filesTabs.includes(project.id))
  const lit = useStore(s => s.mode === 'files' && s.activeFiles === project.id)
  const history = useStore(s => s.projectPages[project.id] === 'history')
  const unsaved = useStore(s => {
    const view = s.fileViews[projectOwner(project.id)]
    return !!view && view.open.some(r => s.unsaved.includes(fileKey(r)))
  })
  if (!open) return null
  return (
    <div
      role="tab"
      aria-selected={lit}
      className={`tab files-tab-button${lit ? ' active' : ''}${unsaved ? ' unsaved' : ''}`}
      data-project={project.id}
      title={`${history ? 'The history of' : 'The files of'} ${project.name}'s code repo${unsaved ? '\nSome files are not saved' : ''}`}
      onClick={() => showFilesTab(project.id)}
      onMouseDown={e => e.button === 1 && e.preventDefault()}
      onAuxClick={e => e.button === 1 && void closeFilesTab(project.id)}
      onContextMenu={e => openContextMenu(e, [{ label: 'Close the tab', onSelect: () => void closeFilesTab(project.id) }])}
    >
      <Icon name={history ? 'branch' : 'file'} />
      <span className="tab-project">{history ? 'History' : 'Files'}</span>
      <button
        className="tab-close"
        aria-label="Close the Files tab"
        onClick={e => {
          e.stopPropagation()
          void closeFilesTab(project.id)
        }}
      >
        ×
      </button>
    </div>
  )
}

/** A project tab's menu: its own window, its files, closing it, then the project's own menu. */
function tabMenu(tab: Tab): MenuItem[] {
  const project = useStore.getState().projects.find(p => p.id === projectIdOf(tab.path))
  return [
    { label: 'Open in its own window', onSelect: () => actions.popOutProject(projectIdOf(tab.path)) },
    {
      label: 'Files',
      hint: 'Ctrl+P',
      onSelect: () => showFilesTab(projectIdOf(tab.path), 'files'),
    },
    { label: 'History', onSelect: () => showFilesTab(projectIdOf(tab.path), 'history') },
    { label: 'Close the tab', onSelect: () => actions.closeTab(tab.path) },
    ...(project ? ['separator' as const, ...projectMenu(project, false)] : []),
  ]
}

/**
 * A project's tab: its board, the first button of its row when it has sessions. `own` paints it in
 * its project's colours, on the last row, where it sits among other projects' tabs.
 */
function ProjectTab({ tab, active, own }: { tab: Tab; active: boolean; own?: boolean }) {
  const tree = useStore(s => s.tree)
  const project = useStore(s => s.projects.find(p => tab.path.startsWith(`${p.id}:`)))
  const drag = useTabDrag(tab.path)
  const colours = useOwnColours(own ? projectIdOf(tab.path) : undefined)
  const node = findNode(tree, tab.path)
  // The main board goes by the project's name alone; another board follows it.
  const sub = tab.path === project?.mainBoard ? undefined : (node?.title ?? tab.path)
  return (
    <div
      ref={drag.ref}
      style={own ? { ...colours, ...drag.style } : drag.style}
      {...drag.listeners}
      role="tab"
      aria-selected={active}
      className={`tab${active ? ' active' : ''}${own ? ' own' : ''}`}
      data-project={projectIdOf(tab.path)}
      onClick={() => actions.showTab(tab.path)}
      onAuxClick={e => e.button === 1 && actions.closeTab(tab.path)}
      onContextMenu={e => openContextMenu(e, tabMenu(tab))}
      title={tab.path}
    >
      <ProjectMark project={project} />
      <span className="tab-project">{project?.name ?? node?.title ?? tab.path}</span>
      {sub !== undefined && <span className="tab-sub">› {sub}</span>}
      <button
        className="tab-popout"
        aria-label="Open in its own window"
        title="Open in its own window"
        // Not a drag of the tab: the press stays the button's.
        onPointerDown={e => e.stopPropagation()}
        onClick={e => {
          e.stopPropagation()
          actions.popOutProject(projectIdOf(tab.path))
        }}
      >
        <Icon name="window" />
      </button>
      <button
        className="tab-close"
        aria-label="Close tab"
        onClick={e => {
          e.stopPropagation()
          actions.closeTab(tab.path)
        }}
      >
        ×
      </button>
    </div>
  )
}

/**
 * The first button of the row of a project with sessions but no tab here: its tab was closed, or
 * it is in a window of its own. It is its board all the same: a click shows the project's main
 * board in a tab again, or brings its window up.
 */
function BoardButton({ project }: { project: ProjectNode }) {
  const away = useStore(s => !!s.projectsOut[project.id])
  return (
    <div
      role="tab"
      aria-selected={false}
      className={`tab closed${away ? ' away' : ''}`}
      data-project={project.id}
      title={away ? 'In a window of its own: a click brings it up' : 'Its tab is closed: a click opens its main board'}
      onClick={() => void actions.showProject(project.id)}
      onContextMenu={e => openContextMenu(e, projectMenu(project))}
    >
      <ProjectMark project={project} />
      <span className="tab-project">{project.name}</span>
      {away && (
        <i className="session-away" role="img" aria-label="In a window of its own">
          ⧉
        </i>
      )}
    </div>
  )
}

/**
 * *n waiting for you*: the sessions at their prompt, asking for a permission or stopped on an error,
 * the one in front left out of the count. A click shows the next one down the side panel.
 */
function WaitingForYou() {
  const count = useStore(s => {
    const front = sessionInFront(s)
    return waitingSessions(s).filter(id => id !== front).length
  })
  if (!count) return null
  return (
    <button
      className="waiting-for-you"
      onClick={() => actions.showNextWaiting()}
      title="Shows the next session waiting for you: its turn, a permission, or an error"
    >
      <i className="term-status waiting" aria-hidden />
      {count} waiting for you
    </button>
  )
}
