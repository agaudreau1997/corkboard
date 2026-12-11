// The tab bar: one tab per project, and nothing else. A tab shows the project's board opened last;
// when one of the project's sessions is in front (picked in the side panel), the tab is lit and
// reads *Project › session*, and a click on it goes back to the board. Sessions have no tabs of
// their own. At its end, *n waiting for you* counts the sessions waiting for the person and goes
// to the next one. A tab dragged out onto the main area, or its window button, moves the project
// into a window of its own; its tab leaves the bar until that window closes.

import { useRef } from 'react'
import { foldName, nameTooltip } from '@shared/sessioncards'
import { sessionProject } from '@shared/sessions'
import { actions, archiveInFront, findNode, projectIdOf, sessionInFront, useStore, waitingSessions, type Tab } from '../state'
import { openContextMenu, type MenuItem } from './ContextMenu'
import { Icon } from './Icon'
import { ProjectMark } from './ProjectMark'
import { projectMenu } from './Sidebar'
import { TabStrip, useTabDrag } from './TabStrip'

export function TabBar() {
  const tabs = useStore(s => s.tabs)
  const activeTab = useStore(s => s.activeTab)
  const bar = useRef<HTMLDivElement>(null)

  return (
    <div className="tabbar" role="tablist" ref={bar}>
      <TabStrip
        ids={tabs.map(t => t.path)}
        bar={bar}
        onReorder={actions.reorderTabs}
        outside={() => document.querySelector<HTMLElement>('.workspace')}
        onOverOutside={over => useStore.getState().tabDragOut !== over && useStore.setState({ tabDragOut: over })}
        onDropOut={path => actions.popOutProject(projectIdOf(path))}
      >
        {tabs.map(tab => (
          <ProjectTab key={tab.path} tab={tab} active={tab.path === activeTab} />
        ))}
      </TabStrip>
      <WaitingForYou />
    </div>
  )
}

/** A project tab's menu: its own window, closing it, then the project's own menu. */
function tabMenu(tab: Tab): MenuItem[] {
  const project = useStore.getState().projects.find(p => p.id === projectIdOf(tab.path))
  return [
    { label: 'Open in its own window', onSelect: () => actions.popOutProject(projectIdOf(tab.path)) },
    { label: 'Close the tab', onSelect: () => actions.closeTab(tab.path) },
    ...(project ? ['separator' as const, ...projectMenu(project, false)] : []),
  ]
}

function ProjectTab({ tab, active }: { tab: Tab; active: boolean }) {
  const tree = useStore(s => s.tree)
  const project = useStore(s => s.projects.find(p => tab.path.startsWith(`${p.id}:`)))
  // The session in front lights its project's tab, which is the active one then, and names it. A
  // session of no project leaves the active tab lit, unnamed: a click on it is the way back.
  const front = useStore(s => {
    const id = active ? sessionInFront(s) : null
    return id ? s.terminals.find(t => t.id === id) : undefined
  })
  const session = front && sessionProject(front) === projectIdOf(tab.path) ? foldName(front.title) : undefined
  const archive = useStore(s => active && archiveInFront(s) === projectIdOf(tab.path))
  const drag = useTabDrag(tab.path)
  const node = findNode(tree, tab.path)
  // The main board goes by the project's name alone; another board, a session, or the project's
  // Archive page follows it.
  const sub = session ?? (archive ? 'Archive' : tab.path === project?.mainBoard ? undefined : (node?.title ?? tab.path))
  return (
    <div
      ref={drag.ref}
      style={drag.style}
      {...drag.listeners}
      role="tab"
      aria-selected={active}
      className={`tab${active ? ' active' : ''}${session !== undefined ? ' session' : ''}`}
      data-project={projectIdOf(tab.path)}
      onClick={() => actions.showTab(tab.path)}
      onAuxClick={e => e.button === 1 && actions.closeTab(tab.path)}
      onContextMenu={e => openContextMenu(e, tabMenu(tab))}
      title={tab.path}
    >
      <ProjectMark project={project} />
      <span className="tab-project">{project?.name ?? node?.title ?? tab.path}</span>
      {sub !== undefined && (
        <span className="tab-sub" title={session !== undefined && front ? nameTooltip(front.title, front.cardIds) : undefined}>
          › {sub}
        </span>
      )}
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
