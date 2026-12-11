// The tab bar, in one of two modes switched at its left end (and by Ctrl+`): *Boards*, one tab per
// project, showing the project's board opened last; and *Agents*, one tab per running session, the
// session filling the main area. Each mode keeps its own tab in front (`activeTab`,
// `activeTerminal`), so a switch lands back where that mode was left; a session is never shown
// inside a project's tab. Every running session has a tab, in the order opened unless dragged into
// another; closing one hides it while a program runs in it (the side panel brings it back), and
// ends an idle shell (`closeTabAction`). The Agents bar ends with **+**, a blank terminal in the
// project in front's code folder. At the bar's end in both modes, *n waiting for you* counts the
// sessions waiting for the person and shows the next one, in Agents. A tab dragged out onto the
// main area moves its project, or its session, into a window of its own; its tab leaves the bar
// until that window closes.

import { useRef } from 'react'
import { foldName, nameTooltip } from '@shared/sessioncards'
import type { PtyInfo } from '@shared/types'
import { actions, findNode, projectIdOf, sessionInFront, sessionTabs, useStore, waitingSessions, type Tab } from '../state'
import { openContextMenu, type MenuItem } from './ContextMenu'
import { Icon } from './Icon'
import { ProjectMark } from './ProjectMark'
import { AgentMark, sessionKind, sessionMenu, sessionState, useTerminalProject } from './SessionView'
import { projectMenu } from './Sidebar'
import { TabStrip, useTabDrag } from './TabStrip'

export function TabBar() {
  const mode = useStore(s => s.mode)
  return (
    <div className={`tabbar mode-${mode}`}>
      <ModeSwitch />
      {mode === 'boards' ? <BoardTabs /> : <AgentTabs />}
      <WaitingForYou />
    </div>
  )
}

/** *Boards | Agents*: which tabs the bar shows, and so what fills the main area. */
function ModeSwitch() {
  const mode = useStore(s => s.mode)
  return (
    <div className="segmented mode-switch" role="radiogroup" aria-label="Tabs" title="Ctrl+` switches">
      <button role="radio" aria-checked={mode === 'boards'} className={mode === 'boards' ? 'on' : ''} onClick={() => actions.setMode('boards')}>
        Boards
      </button>
      <button role="radio" aria-checked={mode === 'agents'} className={mode === 'agents' ? 'on' : ''} onClick={() => actions.setMode('agents')}>
        Agents
      </button>
    </div>
  )
}

/** The Boards mode's tabs: one per project here. */
function BoardTabs() {
  const tabs = useStore(s => s.tabs)
  const activeTab = useStore(s => s.activeTab)
  const bar = useRef<HTMLDivElement>(null)
  return (
    <div className="tab-strip" role="tablist" aria-label="Projects" ref={bar}>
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
    </div>
  )
}

/** The Agents mode's tabs: one per running session not hidden nor in a window of its own, then **+**. */
function AgentTabs() {
  const ids = useStore(s => sessionTabs(s).join('\n'))
  const terminals = useStore(s => s.terminals)
  const front = useStore(sessionInFront)
  const bar = useRef<HTMLDivElement>(null)
  const tabs = ids ? ids.split('\n') : []
  return (
    <>
      <div className="tab-strip" role="tablist" aria-label="Sessions" ref={bar}>
        <TabStrip
          ids={tabs}
          bar={bar}
          onReorder={actions.reorderSessionTabs}
          outside={() => document.querySelector<HTMLElement>('.workspace')}
          onDropOut={id => actions.popOutTerminal(id)}
        >
          {tabs.map(id => {
            const info = terminals.find(t => t.id === id)
            return info ? <SessionTab key={id} info={info} active={id === front} /> : null
          })}
        </TabStrip>
      </div>
      <button
        className="agent-new"
        aria-label="New terminal"
        title="A new terminal, in the code folder of the project in front"
        onClick={() => void actions.newTerminalInFront()}
      >
        <Icon name="plus" />
      </button>
    </>
  )
}

/** A session's tab: its project's mark, its status, its agent and kind, its title folded short. */
function SessionTab({ info, active }: { info: PtyInfo; active: boolean }) {
  const status = useStore(s => s.terminalStatus[info.id])
  const exitCode = useStore(s => s.exited[info.id])
  const attention = useStore(s => s.attention.includes(info.id))
  const project = useTerminalProject(info.boardKey)
  const drag = useTabDrag(info.id)
  const state = sessionState(status, exitCode, attention)
  const kind = sessionKind(info)
  const menu: MenuItem[] = [{ label: 'Close the tab', onSelect: () => void actions.closeSessionTab(info.id) }, 'separator', ...sessionMenu(info)]
  return (
    <div
      ref={drag.ref}
      style={drag.style}
      {...drag.listeners}
      role="tab"
      aria-selected={active}
      className={`agent-tab${active ? ' active' : ''}${exitCode !== undefined ? ' exited' : ''}${state.kind === 'finished' || state.attention ? ' attention' : ''}`}
      data-session={info.id}
      title={[nameTooltip(info.title, info.cardIds), project?.name, kind?.label, state.label].filter(Boolean).join('\n')}
      onClick={() => actions.showSession(info.id)}
      // A middle click closes it, as the × does. Otherwise the press would start autoscroll, and
      // the release on Linux would paste the selection.
      onMouseDown={e => e.button === 1 && e.preventDefault()}
      onMouseUp={e => e.button === 1 && e.preventDefault()}
      onAuxClick={e => {
        if (e.button !== 1) return
        e.preventDefault()
        void actions.closeSessionTab(info.id)
      }}
      onContextMenu={e => openContextMenu(e, menu)}
    >
      <ProjectMark project={project} />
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
  const drag = useTabDrag(tab.path)
  const node = findNode(tree, tab.path)
  // The main board goes by the project's name alone; another board follows it.
  const sub = tab.path === project?.mainBoard ? undefined : (node?.title ?? tab.path)
  return (
    <div
      ref={drag.ref}
      style={drag.style}
      {...drag.listeners}
      role="tab"
      aria-selected={active}
      className={`tab${active ? ' active' : ''}`}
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
 * *n waiting for you*: the sessions at their prompt, asking for a permission or stopped on an error,
 * the one in front left out of the count. A click shows the next one down the side panel, in
 * Agents (from Boards too).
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
