import { useEffect, useState } from 'react'
import { ArchivePage } from './components/ArchivePage'
import { BoardPane } from './components/BoardPane'
import { CardDetail, modalField } from './components/CardDetail'
import { ContextMenuHost } from './components/ContextMenu'
import { Modals } from './components/Modals'
import { SearchEverywhere } from './components/SearchEverywhere'
import { RAIL_WIDTH, Sidebar } from './components/Sidebar'
import { TabBar } from './components/TabBar'
import { SESSION_DRAG, SessionStage } from './components/SessionView'
import { StatusBar } from './components/StatusBar'
import { actions, archiveInFront, sessionInFront, useStore } from './state'
import { useProjectTheme } from './theme'

export function App() {
  const config = useStore(s => s.config)
  const activeTab = useStore(s => s.activeTab)
  const session = useStore(sessionInFront)
  const archive = useStore(archiveInFront)
  const [dropping, setDropping] = useState(false)
  const tabOver = useStore(s => s.tabDragOut)
  const toast = useStore(s => s.toast)
  const sidebarWidth = useStore(s => (s.sidebarCollapsed ? RAIL_WIDTH : s.sidebarWidth))
  useProjectTheme()

  useBoardKeys(true)

  if (config === undefined) return <div className="splash">Loading…</div>
  if (!config.projects.length) {
    return (
      <div className="splash">
        <h1>Corkboard</h1>
        <p>Add a project: a board repo (a git repo of board folders), new or existing.</p>
        <button className="primary" onClick={() => actions.setModal({ kind: 'addProject' })}>
          Add project…
        </button>
        <Modals />
      </div>
    )
  }

  return (
    <div className="app" style={{ gridTemplateColumns: `${sidebarWidth}px 1fr` }}>
      <Sidebar />
      <main className="main">
        <TabBar />
        {/* The board and the sessions take turns here: a session in front fills it all. A
            project's Archive page takes its board's place in the tab. */}
        <div
          className={`workspace${dropping ? ' drop-session' : ''}${tabOver ? ' drop-tab' : ''}`}
          // A session's row dropped here moves the session into a window of its own.
          onDragOver={e => {
            if (!e.dataTransfer.types.includes(SESSION_DRAG)) return
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
            setDropping(true)
          }}
          onDragLeave={e => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDropping(false)}
          onDrop={e => {
            const id = e.dataTransfer.getData(SESSION_DRAG)
            setDropping(false)
            if (!id) return
            e.preventDefault()
            actions.popOutTerminal(id)
          }}
        >
          {!session &&
            (archive ? (
              <ArchivePage project={archive} />
            ) : activeTab ? (
              <BoardPane key={activeTab} path={activeTab} />
            ) : (
              <EmptyState />
            ))}
          {!session && <CardDetail />}
          <SessionStage />
        </div>
        {/* Under the board and under a session alike: the project's code repos, and its sync when it needs a word. */}
        <StatusBar />
      </main>
      <SearchEverywhere />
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

/**
 * The keys of a window showing boards: Escape leaves the open card's field, then closes the card,
 * then clears the selection; and in the main window, Ctrl+` goes between a board and a session and
 * Ctrl+K opens the search (the main window has it, in its side panel).
 */
export function useBoardKeys(main: boolean) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (main && e.ctrlKey && e.key === '`') {
        e.preventDefault()
        actions.toggleSession()
      } else if (main && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        // Search everywhere, and Ctrl+K again puts it away. A terminal keeps the key (a shell's
        // kill to the end of the line), and a dialog keeps the window to itself.
        if (useStore.getState().modal || (e.target as Element | null)?.closest?.('.session-view')) return
        e.preventDefault()
        actions.openSearch(!useStore.getState().searchOpen)
      } else if (e.key === 'Escape' && !useStore.getState().modal && !useStore.getState().contextMenu && !useStore.getState().searchOpen) {
        // A field of the open card is left first, which saves it; the next Escape closes the card.
        const field = modalField()
        if (field) {
          field.blur()
          return
        }
        actions.closeCard()
        // A text field (a rename, the terminal) keeps Escape for itself.
        const target = e.target as HTMLElement | null
        if (target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), .session-view')) return
        const { activeTab } = useStore.getState()
        if (activeTab) actions.clearSelectionUnder(activeTab)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [main])
}

function EmptyState() {
  return (
    <div className="empty-state">
      <p>Open a board from the side panel, or create one.</p>
      <button onClick={() => actions.setModal({ kind: 'newBoard', parent: '' })}>New board</button>
    </div>
  )
}
