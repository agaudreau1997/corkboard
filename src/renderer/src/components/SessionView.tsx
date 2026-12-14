// A session (a terminal: an agent's, a shell, a run) as the main area shows it: the session whose
// tab is lit in the tab bar fills the main area, under a header naming it. The boards and the
// sessions take turns in the same place rather than sharing the height, so a terminal being worked
// in gets all of it.
// Every session's xterm stays mounted while it isn't shown (hidden, not destroyed), so switching
// keeps its screen, scrollback and selection; only a session in a window of its own leaves, its
// window drawing it, and it is drawn here again from main's scrollback when it comes back.
// An agent's session has more than one view of it, switched in its header: its Conversation (read
// from its agent's transcript, ConversationView.tsx, for an agent that keeps one), its Changes (what
// it changed in its folders, ChangesView.tsx), its Files (its folder's files in an editor,
// FilesView.tsx) and its Terminal; a shell or a run has its terminal alone. The Conversation is
// where such a session opens; the others open on their terminal. The view picked is the store's
// (`sessionViews`), so Ctrl+P can bring a session's Files up.

import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal } from '@xterm/xterm'
import { useEffect, useMemo, useRef, useState } from 'react'
import { agentOf } from '@shared/agents'
import { changeCount } from '@shared/changes'
import { hasConversation } from '@shared/conversation'
import { foldName, headChips, nameTooltip } from '@shared/sessioncards'
import { DEFAULT_COLORS, themeTokens } from '@shared/theme'
import { type ProjectNode, type ProjectTheme, type PtyInfo, type SessionRef, TERMINAL_SIZE, type TerminalStatus } from '@shared/types'
import { sessionHasFiles, sessionOwner } from '../files'
import { actions, api, attachTerminalSink, errorText, projectIdOf, sessionInFront, type SessionViewId, useStore } from '../state'
import { addScreen } from '../screens'
import { repaint, useProjectTheme } from '../theme'
import { ChangesView } from './ChangesView'
import { openContextMenu, openMenuFrom, type MenuItem } from './ContextMenu'
import { ConversationView } from './ConversationView'
import { usePickerKeys } from './FilePicker'
import { FilesView } from './FilesView'
import { ProjectMark } from './ProjectMark'

/** The main area's sessions: the one in front under its header, the others hidden behind it. */
export function SessionStage() {
  const all = useStore(s => s.terminals)
  const poppedOut = useStore(s => s.poppedOut)
  // A session in a window of its own is drawn there.
  const terminals = useMemo(() => all.filter(t => !poppedOut.includes(t.id)), [all, poppedOut])
  const front = useStore(sessionInFront)
  const shown = terminals.find(t => t.id === front)
  // Around the terminal in view, its own background, so its project's colours reach the edges.
  const shownColors = terminalColors(useTerminalTheme(shown?.boardKey))
  const shownBackground = shown ? shownColors.background : ''
  const shownPreviewing = useTerminalPreviewing(shown?.boardKey)
  // Painted through `repaint` rather than a style prop, so a theme change fades it with the canvas.
  // Bringing another session to the front swaps it at once, as it swaps the canvas.
  const body = useRef<HTMLDivElement>(null)
  const bodyTerminal = useRef<string | null | undefined>(null)
  useEffect(() => {
    const el = body.current!
    const sameTerminal = bodyTerminal.current === shown?.id
    bodyTerminal.current = shown?.id
    repaint('terminal-body', () => (el.style.background = shownBackground), sameTerminal && !shownPreviewing)
  }, [shownBackground, shown?.id])
  // The view each session was left on; its first view until another is picked.
  const picked = useStore(s => (shown ? s.sessionViews[shown.id] : undefined))
  const view = shown ? viewOf(shown, picked) : 'terminal'
  const onView = (v: SessionViewId) => shown && pickView(shown.id, v)
  useFollowChanges(shown)

  return (
    <section className="session-view" hidden={!shown} aria-label={shown ? `Session: ${foldName(shown.title)}` : undefined}>
      {shown && <SessionHead info={shown} view={view} onView={onView} />}
      {shown && <SessionPage info={shown} view={view} onView={onView} />}
      <div className="terminal-body" ref={body} hidden={view !== 'terminal'}>
        {terminals.map(t => (
          <XTerm key={t.id} info={t} visible={t.id === shown?.id && view === 'terminal'} />
        ))}
      </div>
    </section>
  )
}

/** Picks the view a session shows. */
function pickView(id: string, view: SessionViewId) {
  useStore.setState(s => ({ sessionViews: { ...s.sessionViews, [id]: view } }))
}

/**
 * The views a session's switch offers, in its order: each says which sessions have it. A view to
 * come goes in here, and the switch offers it. The terminal is always there.
 */
const SESSION_VIEWS: { id: SessionViewId; label: string; has: (info: PtyInfo) => boolean }[] = [
  { id: 'conversation', label: 'Conversation', has: info => hasConversation(info, agentOf(info.agent)) },
  { id: 'changes', label: 'Changes', has: info => info.kind !== 'shell' && info.kind !== 'run' },
  { id: 'files', label: 'Files', has: sessionHasFiles },
  { id: 'terminal', label: 'Terminal', has: () => true },
]

function viewsOf(info: PtyInfo) {
  return SESSION_VIEWS.filter(v => v.has(info))
}

/**
 * The view a session shows: the one picked while it still has it, else its Conversation when it
 * has one, else its terminal.
 */
function viewOf(info: PtyInfo, picked: SessionViewId | undefined): SessionViewId {
  const views = viewsOf(info)
  if (picked && views.some(v => v.id === picked)) return picked
  return views[0].id === 'conversation' ? 'conversation' : 'terminal'
}

/** The changes of the session shown, followed while it is: its switch counts them. */
function useFollowChanges(shown: PtyInfo | undefined) {
  const followed = shown && viewsOf(shown).some(v => v.id === 'changes') ? shown : null
  useEffect(() => {
    void actions.watchChanges(followed)
    return () => void actions.watchChanges(null)
  }, [followed?.id])
}

/**
 * The view picked of a session, other than its terminal (whose xterm stays mounted beside it). The
 * Conversation follows the transcript while it is here, and lets go of it when it goes.
 */
function SessionPage({ info, view, onView }: { info: PtyInfo; view: SessionViewId; onView: (v: SessionViewId) => void }) {
  if (view === 'conversation') return <ConversationView key={info.id} info={info} onTerminal={() => onView('terminal')} />
  if (view === 'changes') return <ChangesView key={info.id} info={info} />
  if (view === 'files') return <FilesView key={info.id} owner={sessionOwner(info.id)} />
  return null
}

/** The header's switch between a session's views; none for a session with its terminal alone. */
function ViewSwitch({ info, view, onView }: { info: PtyInfo; view: SessionViewId; onView: (v: SessionViewId) => void }) {
  const count = useStore(s => (s.changes?.id === info.id ? changeCount(s.changes.data) : 0))
  const views = viewsOf(info)
  if (views.length < 2) return null
  return (
    <div className="segmented session-views" role="tablist" aria-label="Session view">
      {views.map(v => (
        <button key={v.id} role="tab" aria-selected={v.id === view} className={v.id === view ? 'on' : ''} onClick={() => onView(v.id)}>
          {v.label}
          {v.id === 'changes' && count > 0 && <span className="count">{count}</span>}
        </button>
      ))}
    </div>
  )
}

/**
 * Over the session in front: what it is and how it stands, the cards it works on, and its own
 * window, Claude desktop and its menu. Clicking the project's tab goes back to the board.
 */
function SessionHead({ info, view, onView }: { info: PtyInfo; view: SessionViewId; onView: (v: SessionViewId) => void }) {
  const status = useStore(s => s.terminalStatus[info.id])
  const exitCode = useStore(s => s.exited[info.id])
  const project = useTerminalProject(info.boardKey)
  const desktop = useStore(s => s.desktop)
  const state = sessionState(status, exitCode, false)
  const kind = sessionKind(info)
  const ref = desktopRef(info)
  return (
    <header className="session-head" onContextMenu={e => openContextMenu(e, sessionMenu(info))}>
      <i className={`term-status ${state.kind}`} role="img" aria-label={state.label} />
      <AgentMark info={info} />
      {kind && (
        <i className={`term-kind ${info.kind}`} role="img" aria-label={kind.label}>
          {kind.glyph}
        </i>
      )}
      <span className="session-title" title={`${nameTooltip(info.title, info.cardIds)}\n${info.worktree ?? info.cwd}`}>
        {foldName(info.title)}
      </span>
      <span className="session-state">{state.label}</span>
      {info.boardKey && <SessionChips boardKey={info.boardKey} ids={info.cardIds ?? []} project={project} />}
      <div className="spacer" />
      <ViewSwitch info={info} view={view} onView={onView} />
      {ref && desktop && agentOf(info.agent).desktop && (
        <button className="ghost small" title="Opens this session in the Claude desktop app" onClick={() => openInDesktop(ref)}>
          Claude desktop
        </button>
      )}
      <button className="ghost small" title="Moves the session into a window of its own" onClick={() => actions.popOutTerminal(info.id)}>
        Own window
      </button>
      <button
        className="icon-button small"
        aria-label="Session menu"
        title="Session menu"
        onClick={e => {
          const r = e.currentTarget.getBoundingClientRect()
          openContextMenu({ clientX: r.left, clientY: r.bottom + 4, preventDefault() {}, stopPropagation() {} }, sessionMenu(info))
        }}
      >
        ⋯
      </button>
    </header>
  )
}

/**
 * The cards a session works on, in its header: the first as a chip, and the rest behind a `+n`
 * that opens them in a menu, so a session holding many cards keeps the header on one line.
 */
function SessionChips({ boardKey, ids, project }: { boardKey: string; ids: string[]; project: ProjectNode | undefined }) {
  const board = useStore(s => s.boards[boardKey])
  const { shown, more } = headChips(ids)
  const titleOf = (id: string) => board?.cards.find(c => c.id === id)?.title
  return (
    <>
      {shown.map(id => (
        <button key={id} className="session-card" title={titleOf(id) ?? 'Open the card'} onClick={() => void openSessionCard(boardKey, id)}>
          <ProjectMark project={project} />
          {id}
        </button>
      ))}
      {more.length > 0 && (
        <button
          className="session-card session-more"
          aria-label={`${more.length} more cards`}
          title={more.join(' ')}
          onClick={e =>
            openMenuFrom(
              e.currentTarget,
              more.map(id => ({ label: id, hint: titleOf(id), onSelect: () => void openSessionCard(boardKey, id) })),
            )
          }
        >
          +{more.length}
        </button>
      )}
    </>
  )
}

/** The drag data a session's row carries, which the main area takes as *Open in its own window*. */
export const SESSION_DRAG = 'application/x-corkboard-session'

/**
 * The mark of the agent a session runs, on its own colour: none for a run or a plain shell, which
 * run no agent.
 */
export function AgentMark({ info }: { info: PtyInfo }) {
  if (info.kind === 'run' || info.kind === 'shell') return null
  const agent = agentOf(info.agent)
  return (
    <i className={`agent-mark agent-${agent.id}`} role="img" aria-label={agent.name} title={agent.name}>
      {agent.mark}
    </i>
  )
}

/** A session's menu, in the side panel and over the session alike. */
export function sessionMenu(info: PtyInfo): MenuItem[] {
  const s = useStore.getState()
  const away = s.poppedOut.includes(info.id)
  const ref = desktopRef(info)
  const cards = info.boardKey ? (info.cardIds ?? []) : []
  const open = (id: string) => () => void openSessionCard(info.boardKey!, id)
  const working = s.terminalStatus[info.id] === 'working' || s.terminalStatus[info.id] === 'permission'
  return [
    away
      ? { label: 'Back in the window', onSelect: () => actions.dockTerminal(info.id) }
      : { label: 'Open in its own window', onSelect: () => actions.popOutTerminal(info.id) },
    ...(ref && s.desktop && agentOf(info.agent).desktop ? [{ label: 'Open in Claude desktop', onSelect: () => openInDesktop(ref) }] : []),
    ...(cards.length === 1
      ? [{ label: 'Open its card', hint: cards[0], onSelect: open(cards[0]) }]
      : cards.length
        ? [{ label: 'Open its card', items: cards.map(id => ({ label: id, onSelect: open(id) })) }]
        : []),
    ...(info.sessionId ? [{ label: 'Copy session id', onSelect: () => actions.copy(info.sessionId!, 'the session id') }] : []),
    'separator',
    {
      label: 'End the session',
      hint: working ? 'asks first' : undefined,
      danger: true,
      onSelect: () => void actions.requestCloseTerminal(info.id),
    },
  ]
}

/** Shows a card a session works on, on the board it was opened for (in its project's window). */
async function openSessionCard(boardKey: string, id: string) {
  await actions.showCard(boardKey, id)
}

/**
 * What the Claude desktop app opens a terminal session by: the session as its card recorded it
 * (with the desktop app's own id once found), else its id alone. None for a session that has no
 * id, or isn't a local one (a cloud session, a run, a shell).
 */
function desktopRef(info: PtyInfo): SessionRef | undefined {
  if (!info.sessionId || (info.kind !== 'local' && info.kind !== 'local-worktree')) return undefined
  const boards = Object.values(useStore.getState().boards)
  const recorded = boards.flatMap(b => b.cards.flatMap(c => c.sessions)).find(r => r.id === info.sessionId)
  return recorded ?? { id: info.sessionId, kind: info.kind, started: '' }
}

function openInDesktop(ref: SessionRef) {
  api.tackle.openInDesktop(ref).catch(error => actions.toast(errorText(error), 'error'))
}

/**
 * A session in a window of its own: the window shows that session alone, under a header with its
 * marks, the same switch between its views as in the main window, and *Back in the window*, which
 * closes the window: main takes that as the session coming back to the main window. It opens on its
 * first view, as a session does in the main window.
 */
export function TerminalPopout() {
  const info = useStore(s => s.terminals[0])
  const status = useStore(s => (info ? s.terminalStatus[info.id] : undefined))
  const exitCode = useStore(s => (info ? s.exited[info.id] : undefined))
  const project = useTerminalProject(info?.boardKey)
  const colors = terminalColors(useTerminalTheme(info?.boardKey))
  useProjectTheme(info?.boardKey ? projectIdOf(info.boardKey) : undefined)
  const picked = useStore(s => (info ? s.sessionViews[info.id] : undefined))
  const setPicked = (v: SessionViewId) => info && pickView(info.id, v)
  useFollowChanges(info)
  usePickerKeys()
  if (!info) return <div className="splash">Loading…</div>
  const view = viewOf(info, picked)
  const state = sessionState(status, exitCode, false)
  const kind = sessionKind(info)
  return (
    <div className="terminal-popout" style={{ background: colors.background }}>
      <header className={`session-head${exitCode !== undefined ? ' exited' : ''}`} title={info.worktree ?? info.cwd}>
        <i className={`term-status ${state.kind}`} role="img" aria-label={state.label} />
        {kind && (
          <i className={`term-kind ${info.kind}`} role="img" aria-label={kind.label}>
            {kind.glyph}
          </i>
        )}
        <ProjectMark project={project} />
        <span className="session-title" title={nameTooltip(info.title, info.cardIds)}>
          {foldName(info.title)}
        </span>
        <div className="spacer" />
        <ViewSwitch info={info} view={view} onView={setPicked} />
        <button className="ghost small popout-dock" onClick={() => window.close()} title="Puts this session back in the main window">
          Back in the window
        </button>
      </header>
      <SessionPage info={info} view={view} onView={setPicked} />
      <div className="terminal-body" hidden={view !== 'terminal'}>
        <XTerm info={info} visible={view === 'terminal'} />
      </div>
    </div>
  )
}

/**
 * The kind of session, shown before its title and apart from its status: none for a plain shell
 * (its status already says so). `⎇` is the commits badge and `❯` a shell's status, so a worktree
 * gets `⌥`, a fork in the path.
 */
export function sessionKind(info: PtyInfo): { glyph: string; label: string } | null {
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

/** `attention`: the turn ended out of sight, so the session stands out until it is looked at. */
type SessionState = { kind: TerminalStatus | 'finished' | 'exited' | 'failed'; label: string; attention?: boolean }

/** What a session's icon shows: an ended one first, then its agent's state, a fresh finish standing out. */
export function sessionState(status: TerminalStatus | undefined, exitCode: number | undefined, attention: boolean): SessionState {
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
export function useTerminalProject(boardKey: string | undefined): ProjectNode | undefined {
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
      // The pty's own size until the window lays it out: a session opened on its Conversation
      // draws here unseen, and its screen is read for its asks.
      ...TERMINAL_SIZE,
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
    const unlisted = addScreen(info.id, terminal)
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
      unlisted()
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
