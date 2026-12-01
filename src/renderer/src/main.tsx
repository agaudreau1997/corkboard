import { createRoot } from 'react-dom/client'
import '@xterm/xterm/css/xterm.css'
import '@xyflow/react/dist/style.css'
import './styles.css'
import { App } from './App'
import { ContextMenuHost } from './components/ContextMenu'
import { TerminalPopout } from './components/TerminalPanel'
import { actions, POPOUT } from './state'

// A file dropped where nothing takes it would navigate the window to it, and the board with it.
for (const type of ['dragover', 'drop'] as const) {
  window.addEventListener(type, e => {
    if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
  })
}

// The same page serves a terminal tab popped out into its own window, given its id.
const root = createRoot(document.getElementById('root')!)
if (POPOUT) {
  root.render(
    <>
      <TerminalPopout />
      <ContextMenuHost />
    </>,
  )
  void actions.bootPopout(POPOUT)
} else {
  root.render(<App />)
  void actions.boot()
}
