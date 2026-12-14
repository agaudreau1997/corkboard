// Monaco, the code editor of the Files view and of the Changes view's diffs, set up once for the
// window. Only the editor, its own contributions (find, folding, multi-cursor, the diff editor...) and
// the languages' tokenizers are loaded: no language service, so a TypeScript file shows no errors
// for the imports it can't resolve without the project's types, and the package stays smaller.
// JSON has no tokenizer of its own without its service, so it gets a small one here.
//
// It is loaded on first use (`loadMonaco`), out of the window's first bundle. Its one worker (the
// diff computation and the word index) is built by Vite as a file of its own.
//
// Its colours are the window's tokens (`editorTheme`), read as the browser resolved them and
// defined again whenever the root element's style changes, which is how a project's theme is put
// on (src/renderer/src/theme.ts).

import * as monaco from 'monaco-editor/editor/editor.api'
import 'monaco-editor/features/register.all'
import 'monaco-editor/languages/definitions/register.all'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'
import { EDITOR_TOKENS, type EditorToken, editorTheme, toHex } from '@shared/editortheme'

export type Monaco = typeof monaco

globalThis.MonacoEnvironment = { getWorker: () => new EditorWorker() }

monaco.languages.register({ id: 'json', extensions: ['.json', '.jsonc', '.json5', '.code-workspace'], filenames: ['.babelrc', '.eslintrc'], aliases: ['JSON'] })
monaco.languages.setMonarchTokensProvider('json', {
  tokenizer: {
    root: [
      [/"(?:[^"\\]|\\.)*"(?=\s*:)/, 'string.key.json'],
      [/"(?:[^"\\]|\\.)*"/, 'string'],
      [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, 'number'],
      [/\b(?:true|false|null)\b/, 'keyword'],
      [/\/\/.*$/, 'comment'],
      [/\/\*/, 'comment', '@comment'],
      [/[{}[\],:]/, 'delimiter'],
    ],
    comment: [
      [/[^*]+/, 'comment'],
      [/\*\//, 'comment', '@pop'],
      [/\*/, 'comment'],
    ],
  },
})
monaco.languages.setLanguageConfiguration('json', {
  brackets: [
    ['{', '}'],
    ['[', ']'],
  ],
  autoClosingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '"', close: '"', notIn: ['string'] },
  ],
  comments: { lineComment: '//', blockComment: ['/*', '*/'] },
})

const THEME = 'corkboard'

/** The window's colour tokens as the browser resolved them, in hex. */
function readTokens(): Partial<Record<EditorToken, string>> {
  const probe = document.createElement('i')
  probe.style.display = 'none'
  document.body.appendChild(probe)
  const tokens: Partial<Record<EditorToken, string>> = {}
  for (const name of EDITOR_TOKENS) {
    probe.style.color = ''
    probe.style.color = `var(--${name})`
    const hex = toHex(getComputedStyle(probe).color)
    if (hex) tokens[name] = hex
  }
  probe.remove()
  return tokens
}

let painted = ''
function paintTheme() {
  const theme = editorTheme(readTokens())
  const key = JSON.stringify(theme)
  if (key === painted) return
  painted = key
  monaco.editor.defineTheme(THEME, theme)
  monaco.editor.setTheme(THEME)
}

paintTheme()
new MutationObserver(() => paintTheme()).observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] })

/** The editor's font: the stylesheet's monospace stack. */
export function monoFont(): string {
  return getComputedStyle(document.documentElement).getPropertyValue('--mono').trim() || 'monospace'
}

/** The options every editor of the window shares. */
export const EDITOR_OPTIONS = {
  theme: THEME,
  automaticLayout: true,
  fontSize: 13,
  scrollBeyondLastLine: false,
  minimap: { enabled: true, renderCharacters: false },
  // A plain text field's menu would offer the browser's own items: Monaco's is the one wanted.
  contextmenu: true,
  fixedOverflowWidgets: true,
  renderWhitespace: 'selection' as const,
  smoothScrolling: true,
  stickyScroll: { enabled: true },
}

export { monaco }
