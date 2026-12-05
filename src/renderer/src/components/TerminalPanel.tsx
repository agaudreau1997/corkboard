import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal } from '@xterm/xterm'
import { useEffect, useMemo, useRef } from 'react'
import { DEFAULT_COLORS, themeTokens } from '@shared/theme'
import type { ProjectNode, ProjectTheme, PtyInfo, TerminalStatus } from '@shared/types'
import { actions, api, attachTerminalSink, projectIdOf, useStore } from '../state'
import { repaint, useProjectTheme } from '../theme'
import { openContextMenu, type MenuItem } from './ContextMenu'
import { Icon } from './Icon'
import { ProjectMark } from './ProjectMark'
import { TabStrip, useTabDrag } from './TabStrip'

export function TerminalPanel() {
  const all = useStore(s => s.terminals)
  const poppedOut = useStore(s => s.poppedOut)
  // A tab in a window of its own leaves the strip; its status still counts here.
  const terminals = useMemo(() => all.filter(t => !poppedOut.includes(t.id)), [all, poppedOut])
  const active = useStore(s => s.activeTerminal)
  const open = useStore(s => s.terminalOpen)
  const height = useStore(s => s.terminalHeight)
  const activeTab = useStore(s => s.activeTab)
  const attention = useStore(s => s.attention)
  // Around the terminal in view, its own background, so its project's colours reach the edges.
  const shown = terminals.find(t => t.id === active)
  const shownColors = terminalColors(useTerminalTheme(shown?.boardKey))
  const shownBackground = shown ? shownColors.background : ''
  const shownPreviewing = useTerminalPreviewing(shown?.boardKey)
  // Painted through `repaint` rather than a style prop, so a theme change fades it with the canvas.
  // Bringing another terminal in view swaps it at once, as it swaps the canvas.
  const body = useRef<HTMLDivElement>(null)
  const bodyTerminal = useRef<string | null | undefined>(null)
  const bar = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = body.current!
    const sameTerminal = bodyTerminal.current === shown?.id
    bodyTerminal.current = shown?.id
    repaint('terminal-body', () => (el.style.background = shownBackground), sameTerminal && !shownPreviewing)
  }, [shownBackground, shown?.id])

  return (
    <div className={`terminal-panel${open ? ' open' : ''}`} style={{ height: open ? height : 34 }}>
      {open && <ResizeHandle />}
      <div className="terminal-tabs" ref={bar}>
        <button
          className={`terminal-toggle${open ? ' open' : ''}`}
          aria-expanded={open}
          onClick={() => useStore.setState(s => ({ terminalOpen: !s.terminalOpen }))}
          title="Toggle terminals (Ctrl+`)"
        >
          <Icon name="chevron-up" />
          Terminals
        </button>
        {attention.length > 0 && (
          <button
            className="terminal-finished"
            onClick={() =>
              poppedOut.includes(attention[0])
                ? actions.popOutTerminal(attention[0]) // brings its window up
                : useStore.setState({ activeTerminal: attention[0], terminalOpen: true })
            }
            title={
              attention.length === 1
                ? 'Claude finished in a tab you have not looked at: show it'
                : `Claude finished in ${attention.length} tabs you have not looked at: show the first`
            }
          >
            <i className="term-status finished" aria-hidden />
            {attention.length}
          </button>
        )}
        <div className="terminal-tab-scroll">
          <TabStrip ids={terminals.map(t => t.id)} bar={bar} onReorder={actions.reorderTerminals}>
            {terminals.map(t => (
              <TerminalTab key={t.id} info={t} active={t.id === active} />
            ))}
          </TabStrip>
        </div>
        <button className="ghost small" onClick={() => void actions.newTerminal(activeTab ?? undefined)} title="New shell">
          +
        </button>
      </div>
      <div className="terminal-body" ref={body} style={{ display: open ? 'block' : 'none' }}>
        {terminals.map(t => (
          <XTerm key={t.id} info={t} visible={open && t.id === active} />
        ))}
        {!terminals.length && (
          <p className="muted pad">
            {poppedOut.length
              ? poppedOut.length === 1
                ? 'One terminal is in a window of its own: its Dock back, or closing that window, puts it here again.'
                : `${poppedOut.length} terminals are in windows of their own: Dock back, or closing a window, puts its terminal here again.`
              : "No terminals. Tackling a card opens one here; + opens a shell in the board's code repo."}
          </p>
        )}
      </div>
    </div>
  )
}

function TerminalTab({ info, active }: { info: PtyInfo; active: boolean }) {
  const status = useStore(s => s.terminalStatus[info.id])
  const exitCode = useStore(s => s.exited[info.id])
  const attention = useStore(s => s.attention.includes(info.id))
  const state = tabState(status, exitCode, attention)
  const project = useTerminalProject(info.boardKey)
  const kind = tabKind(info)
  const tab = useRef<HTMLDivElement>(null)
  const drag = useTabDrag(info.id)
  // The strip scrolls sideways: bring a tab into view when it becomes the one shown.
  useEffect(() => {
    if (active) tab.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active])
  return (
    <div
      ref={el => {
        tab.current = el
        drag.ref(el)
      }}
      style={drag.style}
      {...drag.listeners}
      className={`terminal-tab${active ? ' active' : ''}${exitCode !== undefined ? ' exited' : ''}${state.kind === 'finished' || state.attention ? ' attention' : ''}`}
      onClick={() => useStore.setState({ activeTerminal: info.id, terminalOpen: true })}
      // A middle click closes the tab, as in a browser. Otherwise the press would start autoscroll,
      // and the release on Linux would paste the selection into the focused terminal.
      onMouseDown={e => e.button === 1 && e.preventDefault()}
      onMouseUp={e => e.button === 1 && e.preventDefault()}
      onAuxClick={e => {
        if (e.button !== 1) return
        e.preventDefault()
        void actions.requestCloseTerminal(info.id)
      }}
      onContextMenu={e =>
        openContextMenu(e, [
          { label: 'Pop out', onSelect: () => actions.popOutTerminal(info.id) },
          'separator',
          { label: 'Close', danger: true, onSelect: () => void actions.requestCloseTerminal(info.id) },
        ])
      }
      title={[info.title, kind?.label, state.label, project?.name, info.worktree ?? info.cwd].filter(Boolean).join('\n')}
    >
      <i className={`term-status ${state.kind}${state.attention ? ' attention' : ''}`} role="img" aria-label={state.label} />
      {kind && (
        <i className={`term-kind ${info.kind}`} role="img" aria-label={kind.label}>
          {kind.glyph}
        </i>
      )}
      <ProjectMark project={project} />
      <span className="term-title">{info.title}</span>
      <button
        className="tab-close"
        aria-label="Close terminal"
        title="Close (middle-click the tab)"
        onClick={e => {
          e.stopPropagation()
          void actions.requestCloseTerminal(info.id)
        }}
      >
        ×
      </button>
    </div>
  )
}

/**
 * A tab popped out into its own window: the window shows that terminal alone, under a header with
 * the tab's marks and Dock back. Docking closes the window, which main takes as the tab coming back.
 */
export function TerminalPopout() {
  const info = useStore(s => s.terminals[0])
  const status = useStore(s => (info ? s.terminalStatus[info.id] : undefined))
  const exitCode = useStore(s => (info ? s.exited[info.id] : undefined))
  const project = useTerminalProject(info?.boardKey)
  const colors = terminalColors(useTerminalTheme(info?.boardKey))
  useProjectTheme(info?.boardKey ? projectIdOf(info.boardKey) : undefined)
  if (!info) return <div className="splash">Loading…</div>
  const state = tabState(status, exitCode, false)
  const kind = tabKind(info)
  return (
    <div className="terminal-popout" style={{ background: colors.background }}>
      <div className="terminal-tabs">
        <div className={`terminal-tab active${exitCode !== undefined ? ' exited' : ''}`} title={info.worktree ?? info.cwd}>
          <i className={`term-status ${state.kind}`} role="img" aria-label={state.label} />
          {kind && (
            <i className={`term-kind ${info.kind}`} role="img" aria-label={kind.label}>
              {kind.glyph}
            </i>
          )}
          <ProjectMark project={project} />
          <span className="term-title">{info.title}</span>
        </div>
        <button className="ghost small popout-dock" onClick={() => window.close()} title="Put this terminal back in the panel">
          Dock back
        </button>
      </div>
      <div className="terminal-body">
        <XTerm info={info} visible />
      </div>
    </div>
  )
}

/**
 * The kind of session a tab holds, shown before its title and apart from its status: none for a
 * plain shell (its status already says so). `⎇` is the commits badge and `❯` a shell's status, so
 * a worktree gets `⌥`, a fork in the path.
 */
function tabKind(info: PtyInfo): { glyph: string; label: string } | null {
  const kind =
    info.kind === 'local'
      ? { glyph: '▣', label: 'Terminal session, in the code repo' }
      : info.kind === 'local-worktree'
        ? { glyph: '⌥', label: 'Worktree session' }
        : info.kind === 'cloud'
          ? { glyph: '☁', label: 'Cloud session' }
          : info.kind === 'run'
            ? { glyph: '▶', label: info.repo ? `The board's run command, in ${info.repo}` : "The board's run command, in the code repo" }
            : null
  if (!kind || !info.resumed) return kind
  return { glyph: `${kind.glyph}↻`, label: `${kind.label}, resumed` }
}

/** `attention`: the turn ended out of sight, so the tab stands out until it is looked at. */
type TabState = { kind: TerminalStatus | 'finished' | 'exited' | 'failed'; label: string; attention?: boolean }

/** What a tab's icon shows: an ended shell first, then Claude's state, a fresh finish standing out. */
function tabState(status: TerminalStatus | undefined, exitCode: number | undefined, attention: boolean): TabState {
  if (exitCode !== undefined)
    return { kind: exitCode === 0 ? 'exited' : 'failed', label: `Ended (exit code ${exitCode})` }
  if (status === 'working') return { kind: 'working', label: 'Claude is working' }
  if (status === 'permission') return { kind: 'permission', label: 'Claude asks for a permission' }
  if (status === 'error')
    return { kind: 'error', label: 'Claude stopped on an error', attention }
  if (status === 'waiting')
    return attention
      ? { kind: 'finished', label: 'Claude finished: your turn' }
      : { kind: 'waiting', label: 'Claude is waiting for you' }
  return { kind: 'shell', label: 'Shell' }
}

/** The project a terminal was opened for, while the app still has it. */
function useTerminalProject(boardKey: string | undefined): ProjectNode | undefined {
  return useStore(s => (boardKey ? s.projects.find(p => p.id === projectIdOf(boardKey)) : undefined))
}

/**
 * The theme a terminal wears: its own project's (the one being edited, while its settings are
 * open), whichever board is in front. None without a project: the app's colours.
 */
function useTerminalTheme(boardKey: string | undefined): ProjectTheme | null | undefined {
  return useStore(s => {
    if (!boardKey) return undefined
    const id = projectIdOf(boardKey)
    if (s.themePreview?.projectId === id) return s.themePreview.theme
    return s.projects.find(p => p.id === id)?.theme
  })
}

/** Whether the settings of the terminal's project are open, previewing a theme: no fade then. */
function useTerminalPreviewing(boardKey: string | undefined): boolean {
  return useStore(s => !!boardKey && s.themePreview?.projectId === projectIdOf(boardKey))
}

/** The stylesheet's own `--term-bg`, for a terminal whose project has no theme. */
const APP_TERM_BG = '#101216'

/** A terminal's colours: the theme's terminal background, and its accent for the cursor. */
function terminalColors(theme: ProjectTheme | null | undefined) {
  const tokens = themeTokens(theme)
  return {
    background: tokens['--term-bg'] ?? APP_TERM_BG,
    foreground: '#d7dae0',
    cursor: tokens['--accent'] ?? DEFAULT_COLORS.accent,
    selectionBackground: '#3a4252',
  }
}

// Windows terminals paste on Ctrl+V. Elsewhere it goes to the program, and Claude Code pastes an image
// on it. On macOS, Cmd+C and Cmd+V already copy and paste: xterm answers the Edit menu's events.
const WINDOWS = navigator.userAgent.includes('Windows')
const MAC = navigator.userAgent.includes('Macintosh')
const PASTE_KEY = WINDOWS ? 'Ctrl+V' : 'Ctrl+Shift+V'

/**
 * The keys a terminal keeps from the program: Ctrl+Shift+C and Ctrl+Shift+V, Ctrl+V on Windows,
 * and Ctrl+C while there is a selection (without one it stays the program's interrupt).
 */
function clipboardKey(e: KeyboardEvent, terminal: Terminal): 'copy' | 'paste' | null {
  if (MAC || !e.ctrlKey || e.altKey || e.metaKey) return null
  // keyCode, as xterm reads it, so the key that would send ^C is the one that copies on any layout.
  if (e.keyCode === 67) return e.shiftKey || terminal.hasSelection() ? 'copy' : null
  if (e.keyCode === 86) return e.shiftKey || WINDOWS ? 'paste' : null
  return null
}

/** Copies the selection and clears it, so a second Ctrl+C interrupts, as in Windows Terminal. */
function copySelection(terminal: Terminal) {
  const text = terminal.getSelection()
  if (text) api.clipboard.write(text)
  terminal.clearSelection()
}

/** The menu's paste. Bracketed when the program asks, so a shell does not run a script line by line. */
async function pasteInto(terminal: Terminal) {
  const text = await api.clipboard.read()
  if (text) terminal.paste(text)
}

/**
 * Opens a link from the terminal in the browser on Ctrl+click (Cmd+click on macOS), as VS Code's
 * terminal does: a plain click stays a click, so selecting text across a URL still works.
 */
function openLink(event: MouseEvent, uri: string) {
  if (!(MAC ? event.metaKey : event.ctrlKey)) return
  event.preventDefault()
  api.shell.openExternal(uri)
}

function terminalMenu(terminal: Terminal): MenuItem[] {
  // The menu's button took the focus: give it back, so typing goes on in the terminal.
  const then = (act: () => unknown) => () => {
    void act()
    terminal.focus()
  }
  return [
    { label: 'Copy', hint: 'Ctrl+C', disabled: !terminal.hasSelection(), onSelect: then(() => copySelection(terminal)) },
    { label: 'Paste', hint: PASTE_KEY, onSelect: then(() => pasteInto(terminal)) },
    'separator',
    { label: 'Select all', onSelect: then(() => terminal.selectAll()) },
  ]
}

function XTerm({ info, visible }: { info: PtyInfo; visible: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const term = useRef<Terminal | null>(null)
  const fit = useRef<FitAddon | null>(null)
  // A canvas the stylesheet never reaches: the colours go in through xterm's options.
  const theme = useTerminalTheme(info.boardKey)
  const colors = useMemo(() => terminalColors(theme), [theme])
  const previewing = useTerminalPreviewing(info.boardKey)
  const colorsNow = useRef(colors)
  colorsNow.current = colors
  const painted = useRef(colors)

  useEffect(() => {
    const terminal = new Terminal({
      // A Nerd Font first, so prompt themes (starship, powerline) draw their glyphs.
      fontFamily: '"JetBrainsMono Nerd Font Mono", "JetBrainsMono NFM", "JetBrains Mono", "Fira Code", "DejaVu Sans Mono", monospace',
      fontSize: 13,
      cursorBlink: true,
      allowProposedApi: true,
      scrollback: 10000,
      theme: colorsNow.current,
      // OSC 8 links, which Claude Code writes. xterm's own handler opens about:blank and then
      // navigates it, and the window's open handler denies the blank window, so nothing opened.
      linkHandler: { activate: openLink, allowNonHttpProtocols: false },
    })
    const fitAddon = new FitAddon()
    terminal.loadAddon(fitAddon)
    // URLs printed as plain text.
    terminal.loadAddon(new WebLinksAddon(openLink))
    terminal.open(host.current!)
    term.current = terminal
    fit.current = fitAddon
    terminal.attachCustomKeyEventHandler(e => {
      const action = clipboardKey(e, terminal)
      if (!action) return true
      // A paste is left to the browser: xterm takes its paste event before the next key, where
      // reading the clipboard from here would let a quick Enter overtake it.
      if (action === 'copy' && e.type === 'keydown') {
        e.preventDefault()
        copySelection(terminal)
      }
      return false
    })
    const input = terminal.onData(data => api.pty.write(info.id, data))
    const detach = attachTerminalSink(info.id, data => terminal.write(data))
    const observer = new ResizeObserver(() => {
      if (!host.current?.offsetParent) return
      try {
        fitAddon.fit()
        api.pty.resize(info.id, terminal.cols, terminal.rows)
      } catch {
        /* not laid out yet */
      }
    })
    observer.observe(host.current!)
    return () => {
      observer.disconnect()
      input.dispose()
      detach()
      terminal.dispose()
    }
  }, [info.id])

  useEffect(() => {
    const terminal = term.current
    if (!terminal || painted.current === colors) return
    painted.current = colors
    // In step with the window's fade: the canvas repaints once the old window is captured.
    repaint(`terminal:${info.id}`, () => term.current === terminal && (terminal.options.theme = colors), !previewing)
  }, [colors])

  useEffect(() => {
    if (!visible || !term.current || !fit.current) return
    requestAnimationFrame(() => {
      try {
        fit.current!.fit()
        api.pty.resize(info.id, term.current!.cols, term.current!.rows)
        term.current!.focus()
      } catch {
        /* hidden */
      }
    })
  }, [visible, info.id])

  return (
    <div
      className="xterm-host"
      ref={host}
      style={{ display: visible ? 'block' : 'none' }}
      data-pty={info.id}
      onContextMenu={e => term.current && openContextMenu(e, terminalMenu(term.current))}
    />
  )
}

function ResizeHandle() {
  return (
    <div
      className="resize-y"
      onPointerDown={e => {
        const startY = e.clientY
        const start = useStore.getState().terminalHeight
        const move = (ev: PointerEvent) =>
          useStore.setState({
            terminalHeight: Math.min(window.innerHeight - 160, Math.max(140, start - (ev.clientY - startY))),
          })
        const up = () => {
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', up)
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', up)
      }}
    />
  )
}
