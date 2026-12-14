// The code editor's colours (Monaco, in the Files view and the Changes view's diffs), made from the
// window's own colour tokens: the stylesheet's `:root`, or a project's theme over it. Monaco paints
// its own canvas-like layers from a theme it is given in hex, so the renderer reads each token as
// the browser resolved it (`rgb(…)`), turns it to hex here, and defines the theme again whenever
// the window's tokens change. Syntax takes the tokens' accents too, so no colour in the editor is
// one the project's theme can't reach.
//
// Pure (no DOM, no Monaco), so the tests run it.

/** The tokens the editor's theme is made of, by their names in the stylesheet (without `--`). */
export const EDITOR_TOKENS = [
  'bg',
  'bg-2',
  'bg-3',
  'panel',
  'line',
  'line-2',
  'text',
  'text-2',
  'muted',
  'accent',
  'hover',
  'red',
  'green',
  'blue',
  'purple',
  'cyan',
  'idea',
  'diff-add',
  'diff-del',
  'scrollbar',
] as const

export type EditorToken = (typeof EDITOR_TOKENS)[number]

/** A Monaco theme, as `monaco.editor.defineTheme` takes it. */
export type EditorThemeData = {
  base: 'vs' | 'vs-dark'
  inherit: boolean
  rules: { token: string; foreground?: string; fontStyle?: string }[]
  colors: Record<string, string>
}

/**
 * A colour as `getComputedStyle` gives it (`rgb(1, 2, 3)`, `rgba(1, 2, 3, 0.5)`, `rgb(1 2 3 / 50%)`,
 * `color(srgb 0.1 0.2 0.3)`) or as hex, in `#rrggbb` or `#rrggbbaa`; undefined for anything else.
 */
export function toHex(css: string): string | undefined {
  const value = css.trim().toLowerCase()
  if (/^#[0-9a-f]{6}([0-9a-f]{2})?$/.test(value)) return value
  if (/^#[0-9a-f]{3}$/.test(value)) return `#${[...value.slice(1)].map(c => c + c).join('')}`
  const byte = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
  const alpha = (a: string | undefined) => {
    if (a === undefined) return ''
    const n = a.endsWith('%') ? Number(a.slice(0, -1)) / 100 : Number(a)
    return Number.isFinite(n) && n < 1 ? byte(n * 255) : ''
  }
  const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)\s*(?:[,/]\s*([\d.]+%?))?\s*\)$/.exec(value)
  if (rgb) return `#${byte(Number(rgb[1]))}${byte(Number(rgb[2]))}${byte(Number(rgb[3]))}${alpha(rgb[4])}`
  const srgb = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+%?))?\s*\)$/.exec(value)
  if (srgb) return `#${byte(Number(srgb[1]) * 255)}${byte(Number(srgb[2]) * 255)}${byte(Number(srgb[3]) * 255)}${alpha(srgb[4])}`
  return undefined
}

/** Whether a colour is light: a light background takes Monaco's light base. */
export function isLight(hex: string): boolean {
  const n = (i: number) => parseInt(hex.slice(i, i + 2), 16) / 255
  const lum = 0.2126 * n(1) + 0.7152 * n(3) + 0.0722 * n(5)
  return lum > 0.5
}

/** A colour with an alpha, in hex (`#rrggbb` + `aa`). */
function withAlpha(hex: string, alpha: number): string {
  return hex.slice(0, 7) + Math.round(alpha * 255).toString(16).padStart(2, '0')
}

/** The editor's theme from the window's tokens (hex, by name); a token missing leaves Monaco's own. */
export function editorTheme(tokens: Partial<Record<EditorToken, string>>): EditorThemeData {
  const bg = tokens.bg ?? '#161616'
  const light = isLight(bg)
  const colors: Record<string, string> = {}
  const set = (name: string, value: string | undefined) => value && (colors[name] = value)
  set('editor.background', bg)
  set('editor.foreground', tokens.text)
  set('editorLineNumber.foreground', tokens.muted)
  set('editorLineNumber.activeForeground', tokens['text-2'])
  set('editor.lineHighlightBackground', tokens['bg-2'])
  set('editor.lineHighlightBorder', tokens['bg-2'])
  set('editorCursor.foreground', tokens.accent)
  if (tokens.accent) {
    set('editor.selectionBackground', withAlpha(tokens.accent, light ? 0.3 : 0.25))
    set('editor.inactiveSelectionBackground', withAlpha(tokens.accent, 0.12))
    set('editor.selectionHighlightBackground', withAlpha(tokens.accent, 0.12))
    set('editor.wordHighlightBackground', withAlpha(tokens.accent, 0.1))
    set('editor.findMatchBackground', withAlpha(tokens.accent, 0.45))
    set('editor.findMatchHighlightBackground', withAlpha(tokens.accent, 0.2))
    set('focusBorder', withAlpha(tokens.accent, 0.6))
    set('editorBracketMatch.border', withAlpha(tokens.accent, 0.6))
  }
  set('editorIndentGuide.background1', tokens.line)
  set('editorIndentGuide.activeBackground1', tokens['line-2'])
  set('editorWhitespace.foreground', tokens.line)
  set('editorGutter.background', bg)
  set('editorWidget.background', tokens.panel)
  set('editorWidget.border', tokens['line-2'])
  set('editorSuggestWidget.background', tokens.panel)
  set('editorSuggestWidget.border', tokens['line-2'])
  set('editorHoverWidget.background', tokens.panel)
  set('editorHoverWidget.border', tokens['line-2'])
  set('input.background', tokens['bg-3'])
  set('input.foreground', tokens.text)
  set('input.border', tokens['line-2'])
  set('dropdown.background', tokens.panel)
  set('list.hoverBackground', tokens.hover)
  set('list.activeSelectionBackground', tokens.hover)
  set('menu.background', tokens.panel)
  set('menu.foreground', tokens.text)
  set('scrollbarSlider.background', tokens.scrollbar && withAlpha(tokens.scrollbar, 0.6))
  set('scrollbarSlider.hoverBackground', tokens.scrollbar)
  set('scrollbarSlider.activeBackground', tokens.scrollbar)
  set('minimap.background', bg)
  set('editorOverviewRuler.border', tokens.line)
  // The diff editor: the window's own diff tints for whole lines, stronger ones for the changed text.
  set('diffEditor.insertedLineBackground', tokens['diff-add'])
  set('diffEditor.removedLineBackground', tokens['diff-del'])
  set('diffEditor.insertedTextBackground', tokens.green && withAlpha(tokens.green, 0.25))
  set('diffEditor.removedTextBackground', tokens.red && withAlpha(tokens.red, 0.25))
  set('diffEditorGutter.insertedLineBackground', tokens['diff-add'])
  set('diffEditorGutter.removedLineBackground', tokens['diff-del'])
  set('diffEditor.diagonalFill', tokens.line)
  set('diffEditor.unchangedRegionBackground', tokens['bg-2'])
  set('diffEditor.unchangedRegionForeground', tokens.muted)
  const fg = (hex: string | undefined) => hex?.slice(1, 7)
  const rules: EditorThemeData['rules'] = [
    { token: '', foreground: fg(tokens.text) },
    { token: 'comment', foreground: fg(tokens.muted), fontStyle: 'italic' },
    { token: 'keyword', foreground: fg(tokens.purple) },
    { token: 'string', foreground: fg(tokens.green) },
    { token: 'string.escape', foreground: fg(tokens.cyan) },
    { token: 'regexp', foreground: fg(tokens.cyan) },
    { token: 'number', foreground: fg(tokens.idea ?? tokens.accent) },
    { token: 'type', foreground: fg(tokens.blue) },
    { token: 'type.identifier', foreground: fg(tokens.blue) },
    { token: 'tag', foreground: fg(tokens.red) },
    { token: 'attribute.name', foreground: fg(tokens.accent) },
    { token: 'attribute.value', foreground: fg(tokens.green) },
    { token: 'key', foreground: fg(tokens.cyan) },
    { token: 'string.key.json', foreground: fg(tokens.cyan) },
    { token: 'variable', foreground: fg(tokens.text) },
    { token: 'constant', foreground: fg(tokens.idea ?? tokens.accent) },
    { token: 'delimiter', foreground: fg(tokens['text-2']) },
    { token: 'operator', foreground: fg(tokens['text-2']) },
    { token: 'metatag', foreground: fg(tokens.red) },
    { token: 'annotation', foreground: fg(tokens.accent) },
  ].filter(r => r.foreground !== undefined || r.fontStyle)
  return { base: light ? 'vs' : 'vs-dark', inherit: true, rules, colors }
}
