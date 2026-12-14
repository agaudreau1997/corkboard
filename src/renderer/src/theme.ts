// Paints the window in the colours of the project in front: the theme's tokens go on the root
// element over the stylesheet's own, and come off again when another project (or none) is in front.
// With a session in front, the project in front is that session's, so its conversation and its
// changes wear the colours its terminal does, not those of the board last seen;
// a session of no project (a shell opened with no board) shows the app's own.
// The terminals are not painted from here: each wears its own project's colours (SessionView).
//
// A change crossfades through a view transition: the browser fades a snapshot of the whole window,
// canvases included, where CSS transitions would miss the terminals and restyle every element on
// each frame. The terminals' repaints go through `repaint` too, so a theme.json edit fades the
// window and its project's terminals together rather than the terminals jumping ahead. The first
// paint, a reduced-motion setting and the theme editor's picks (a fade per step of a picker's drag
// would trail the pointer) swap at once.
//
// An element can also wear one project's colours whatever the window's (`useOwnColours`): each row
// of the tab bar shows its own project's, so the bar says which sessions are whose at a glance.

import { type CSSProperties, useEffect, useMemo, useRef } from 'react'
import { ownTokens, SCHEME_PROPS, themeTokens, TOKEN_NAMES } from '@shared/theme'
import type { ProjectTheme } from '@shared/types'
import { projectIdOf, sessionInFront, type State, useStore } from './state'

let applied: string[] = []
// The repaints waiting for the fade under way to capture the old window, by what they paint.
const pending = new Map<string, () => void>()

/**
 * Runs a change of colours, crossfaded unless `fade` is false or motion is reduced. Changes made in
 * the same task share one fade; `key` names what the change paints, so a newer one replaces one
 * still waiting, and an instant one cancels it.
 */
export function repaint(key: string, update: () => void, fade: boolean): void {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  if (!fade || reduced || !document.startViewTransition) {
    pending.delete(key)
    return update()
  }
  const starting = pending.size === 0
  pending.set(key, update)
  if (!starting) return
  // The updates run a frame later, once the old window is captured.
  const transition = document.startViewTransition(() => {
    const updates = [...pending.values()]
    pending.clear()
    for (const run of updates) run()
  })
  // A fade overtaken by the next change is skipped, which rejects `ready`: the swap still happens.
  transition.ready.catch(() => {})
}

function paint(theme: ProjectTheme | null | undefined): void {
  const style = document.documentElement.style
  for (const name of applied) style.removeProperty(name)
  const tokens = themeTokens(theme)
  for (const [name, value] of Object.entries(tokens)) style.setProperty(name, value)
  applied = Object.keys(tokens)
}

/**
 * The theme on screen: the one being edited in the settings, else that of the session or the board
 * in front, or of `projectId` when given (a pop-out terminal's).
 */
export function useProjectTheme(projectId?: string): void {
  const previewing = useStore(s => !!s.themePreview)
  const theme = useStore(s => {
    if (s.themePreview) return s.themePreview.theme
    const id = projectId ?? projectInFront(s)
    return s.projects.find(p => p.id === id)?.theme
  })
  const painted = useRef(false)
  useEffect(() => {
    repaint('window', () => paint(theme), painted.current && !previewing)
    painted.current = true
  }, [theme, previewing])
}

/** The project of what fills the main area: the session in front's, else the Files tab's or the board tab's. */
function projectInFront(s: State): string | undefined {
  const session = sessionInFront(s)
  if (session) {
    const board = s.terminals.find(t => t.id === session)?.boardKey
    return board ? projectIdOf(board) : undefined
  }
  if (s.mode === 'files' && s.activeFiles) return s.activeFiles
  return s.activeTab ? projectIdOf(s.activeTab) : undefined
}

let app: Record<string, string> | undefined

/**
 * The stylesheet's own values of the properties a theme sets, read from its `:root` rule: the
 * root element's computed ones are the window's project's, once a theme is painted on it.
 */
function appTokens(): Record<string, string> {
  if (app) return app
  const out: Record<string, string> = {}
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList
    try {
      rules = sheet.cssRules
    } catch {
      continue
    }
    for (const rule of Array.from(rules)) {
      if (!(rule instanceof CSSStyleRule) || rule.selectorText !== ':root') continue
      for (const name of [...TOKEN_NAMES, ...SCHEME_PROPS]) {
        const value = rule.style.getPropertyValue(name).trim()
        if (value) out[name] = value
      }
    }
  }
  // Kept once found: the stylesheet does not change while the window is open.
  if (Object.keys(out).length) app = out
  return out
}

/**
 * The inline style that paints an element in a project's own colours (the one being edited, while
 * its settings are open), whichever project the window shows; with no project, the app's own.
 */
export function useOwnColours(projectId: string | undefined): CSSProperties {
  const theme = useStore(s => {
    if (!projectId) return undefined
    if (s.themePreview?.projectId === projectId) return s.themePreview.theme
    return s.projects.find(p => p.id === projectId)?.theme
  })
  return useMemo(() => {
    const style: Record<string, string> = {}
    for (const [name, value] of Object.entries(ownTokens(theme, appTokens()))) style[name === 'color-scheme' ? 'colorScheme' : name] = value
    return style as CSSProperties
  }, [theme])
}
