import { useRef } from 'react'
import { actions, findNode, oneTabPerProject, useStore, type Tab } from '../state'
import { ProjectMark } from './ProjectMark'
import { TabStrip, useTabDrag } from './TabStrip'

export function TabBar() {
  const tabs = useStore(s => s.tabs)
  const activeTab = useStore(s => s.activeTab)
  // A tab that stands for a project rather than one board names the project even when it is the only one.
  const named = useStore(s => oneTabPerProject(s) || s.projects.length > 1)
  const bar = useRef<HTMLDivElement>(null)

  return (
    <div className="tabbar" role="tablist" ref={bar}>
      <TabStrip ids={tabs.map(t => t.path)} bar={bar} onReorder={actions.reorderTabs}>
        {tabs.map(tab => (
          <BoardTab key={tab.path} tab={tab} active={tab.path === activeTab} named={named} />
        ))}
      </TabStrip>
    </div>
  )
}

function BoardTab({ tab, active, named }: { tab: Tab; active: boolean; named: boolean }) {
  const tree = useStore(s => s.tree)
  const project = useStore(s => s.projects.find(p => tab.path.startsWith(`${p.id}:`)))
  const drag = useTabDrag(tab.path)
  const node = findNode(tree, tab.path)
  const parent = tab.path.includes('/') ? findNode(tree, tab.path.slice(0, tab.path.lastIndexOf('/'))) : undefined
  return (
    <div
      ref={drag.ref}
      style={drag.style}
      {...drag.listeners}
      role="tab"
      aria-selected={active}
      className={`tab${active ? ' active' : ''}`}
      onClick={() => useStore.setState({ activeTab: tab.path })}
      onAuxClick={e => e.button === 1 && actions.closeTab(tab.path)}
      title={tab.path}
    >
      {named && (
        <span className="tab-parent">
          <ProjectMark project={project} />
          {project?.name} ›
        </span>
      )}
      {parent && <span className="tab-parent">{parent.title} /</span>}
      <span>{node?.title ?? tab.path}</span>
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
