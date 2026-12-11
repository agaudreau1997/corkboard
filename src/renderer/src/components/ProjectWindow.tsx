// A project in a window of its own: its tab's content (the board, map or table in front, the card
// it has open, its Archive page, its status bar) under a slim header with the project's name and
// *Back in the window*. It is a renderer of its own, with a store of its own (`bootProject` in
// state.ts), and no side panel, tab bar, search or sessions: those stay in the main window. Its
// boards change as the main window's do, from the same events, and a board of another project
// opened from here is shown in the main window. Closing it, or *Back in the window*, gives the main window its tab back.

import { useEffect } from 'react'
import { useBoardKeys } from '../App'
import { actions, archiveInFront, PROJECT, useStore } from '../state'
import { useProjectTheme } from '../theme'
import { ArchivePage } from './ArchivePage'
import { BoardPane } from './BoardPane'
import { CardDetail } from './CardDetail'
import { ContextMenuHost } from './ContextMenu'
import { Modals } from './Modals'
import { ProjectMark } from './ProjectMark'
import { StatusBar } from './StatusBar'

export function ProjectWindow() {
  const config = useStore(s => s.config)
  const activeTab = useStore(s => s.activeTab)
  const archive = useStore(archiveInFront)
  const project = useStore(s => s.projects.find(p => p.id === PROJECT))
  const toast = useStore(s => s.toast)
  useProjectTheme(PROJECT ?? undefined)
  useBoardKeys(false)
  useEffect(() => {
    if (project) document.title = project.name
  }, [project?.name])

  if (config === undefined) return <div className="splash">Loading…</div>
  return (
    <div className="project-window">
      <header className="project-window-head">
        <ProjectMark project={project} always />
        <span className="project-window-name">{project?.name ?? PROJECT}</span>
        <div className="spacer" />
        {/* Main takes the window closing as the project coming back, whichever way it closes. */}
        <button className="ghost small" onClick={() => window.close()} title="Puts this project back in the main window's tab bar">
          Back in the window
        </button>
      </header>
      <div className="workspace">
        {archive ? (
          <ArchivePage project={archive} />
        ) : activeTab ? (
          <BoardPane key={activeTab} path={activeTab} />
        ) : (
          <div className="empty-state">
            <p>No board of this project is open here.</p>
          </div>
        )}
        <CardDetail />
      </div>
      <StatusBar />
      <Modals />
      <ContextMenuHost />
      {toast && (
        <div className={`toast ${toast.tone}`}>
          {toast.text}
          {toast.action && (
            <button className="toast-action" onClick={() => actions.toastAction()}>
              {toast.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
