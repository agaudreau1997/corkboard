import { createRoot } from 'react-dom/client'
import '@xterm/xterm/css/xterm.css'
import '@xyflow/react/dist/style.css'
import './styles.css'
import { App } from './App'
import { ContextMenuHost } from './components/ContextMenu'
import { FilePicker } from './components/FilePicker'
import { Modals } from './components/Modals'
import { ProjectWindow } from './components/ProjectWindow'
import { TerminalPopout } from './components/SessionView'
import { actions, POPOUT, PROJECT, type ViewMode } from './state'

// A file dropped where nothing takes it would navigate the window to it, and the board with it.
for (const type of ['dragover', 'drop'] as const) {
  window.addEventListener(type, e => {
    if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
  })
}

// The same page serves a session popped out into its own window, given its id, and a project in a
// window of its own, given its id and the board and view it opens on (state.ts, *Which window*).
const root = createRoot(document.getElementById('root')!)
if (POPOUT) {
  root.render(
    <>
      <TerminalPopout />
      <FilePicker />
      <Modals />
      <ContextMenuHost />
    </>,
  )
  void actions.bootPopout(POPOUT)
} else if (PROJECT) {
  const query = new URLSearchParams(location.search)
  const view = query.get('view')
  root.render(<ProjectWindow />)
  void actions.bootProject(PROJECT, query.get('board') ?? '', view === 'map' || view === 'table' ? view : ('board' as ViewMode))
} else {
  root.render(<App />)
  void actions.boot()
}
