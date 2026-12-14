// Ctrl+Shift+F: the text of every file of the folder in front searched, the way VS Code's search
// does, to find the code to name in a prompt. The folder is the one Ctrl+P lists (the Files view in
// front: a session's, or its project's code repo), and the search is `git grep` there, in main
// (`GrepRunner`): .gitignore respected, untracked files in, binary ones out. Match case, whole word
// and regular expression are toggles (Alt+C, Alt+W, Alt+R, as in VS Code).
//
// A search runs a moment after the typing stops; a newer one stops the one under way. The lines
// found are listed by file, each with its number and the match lit, up to MAX_GREP_MATCHES (the foot
// says when there were more). Enter opens the file at that line in the Files view; Ctrl+Enter names
// it in the session's prompt as `@path#L<n>`. The last query and toggles come back with the panel.

import { useEffect, useMemo, useRef, useState } from 'react'
import { baseName, type GrepMatch, type GrepOptions, type GrepResult, groupMatches, matchRanges, MAX_GREP_MATCHES } from '@shared/files'
import { canMention, mentionInPrompt, openFile } from '../files'
import { api, errorText, useStore } from '../state'
import { RootSwitch, usePickerRoot } from './FilePicker'
import { Icon } from './Icon'

/** How long the typing has to stop before a search runs. */
const SEARCH_DELAY_MS = 180

/** The last search, for the panel to open on again. */
let last = { query: '', opts: {} as GrepOptions }

export function FindInFiles({ owner, seed }: { owner: string; seed?: string }) {
  const { roots, root } = usePickerRoot(owner)
  const [query, setQuery] = useState(seed || last.query)
  const [opts, setOpts] = useState<GrepOptions>(last.opts)
  const [found, setFound] = useState<{ key: string; result?: GrepResult; error?: string }>()
  const [at, setAt] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const mentions = canMention(owner)
  const key = JSON.stringify([root?.dir, query, opts])

  useEffect(() => {
    last = { query, opts }
  }, [query, opts])

  useEffect(() => {
    input.current?.select()
  }, [])

  useEffect(() => {
    if (!root || !query) {
      setFound(undefined)
      return
    }
    let live = true
    const timer = setTimeout(() => {
      api.files.grep(root.dir, query, opts).then(
        result => live && result && setFound({ key, result }),
        error => live && setFound({ key, error: errorText(error) }),
      )
    }, SEARCH_DELAY_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [key])

  const shown = found?.key === key ? found : undefined
  // The lines of a search under way stay until its answer, dimmed: the list doesn't blink per letter.
  const result = shown?.result ?? (query ? found?.result : undefined)
  const groups = useMemo(() => groupMatches(result?.matches ?? []), [result])
  const rows = useMemo(() => groups.flatMap(g => g.matches), [groups])
  const index = Math.min(at, rows.length - 1)
  const current = rows[index]

  useEffect(() => setAt(0), [result])
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [at, result])

  const close = () => useStore.setState({ picker: null })
  const pick = (match: GrepMatch | undefined, how: 'open' | 'mention') => {
    if (!match || !root) return
    close()
    const ref = { dir: root.dir, file: match.file }
    if (how === 'mention') mentionInPrompt(owner, ref, { from: match.line })
    else void openFile(owner, ref, match.line)
  }
  const toggle = (name: keyof GrepOptions) => setOpts(o => ({ ...o, [name]: !o[name] }))
  const TOGGLES: { name: keyof GrepOptions; label: string; title: string; key: string }[] = [
    { name: 'caseSensitive', label: 'Aa', title: 'Match case (Alt+C)', key: 'c' },
    { name: 'word', label: 'ab', title: 'Match whole word (Alt+W)', key: 'w' },
    { name: 'regex', label: '.*', title: 'Use regular expression (Alt+R)', key: 'r' },
  ]

  let n = -1
  return (
    <div className="search-scrim" onMouseDown={e => e.target === e.currentTarget && close()}>
      <div className="search-palette grep-picker" role="dialog" aria-label="Find in files">
        <div className="search-input">
          <Icon name="search" />
          <input
            ref={input}
            autoFocus
            role="combobox"
            aria-expanded
            aria-controls="grep-results"
            aria-activedescendant={current ? `grep-${index}` : undefined}
            aria-label="Find in files"
            placeholder={root ? `Find in the files of ${root.name}` : 'Find in files'}
            spellCheck={false}
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => {
              const flag = e.altKey && !e.ctrlKey && !e.metaKey ? TOGGLES.find(t => t.key === e.key.toLowerCase()) : undefined
              if (flag) {
                e.preventDefault()
                toggle(flag.name)
              } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                const step = e.key === 'ArrowDown' ? 1 : -1
                setAt(i => (rows.length ? (Math.min(i, rows.length - 1) + step + rows.length) % rows.length : 0))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                pick(current, (e.ctrlKey || e.metaKey) && mentions ? 'mention' : 'open')
              } else if (e.key === 'Escape') {
                close()
              } else return
              e.stopPropagation()
            }}
          />
          <div className="grep-toggles">
            {TOGGLES.map(t => (
              <button
                key={t.name}
                className={`grep-toggle${opts[t.name] ? ' on' : ''}`}
                aria-pressed={!!opts[t.name]}
                aria-label={t.title}
                title={t.title}
                onMouseDown={e => e.preventDefault()}
                onClick={() => toggle(t.name)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <kbd>Esc</kbd>
        </div>
        <RootSwitch owner={owner} roots={roots} root={root} />
        <div className={`search-results${query && !shown ? ' stale' : ''}`} id="grep-results" role="listbox" aria-label="Lines found" ref={list}>
          {groups.map(group => (
            <div key={group.file} role="group" aria-label={group.file} className="grep-file">
              <div className="grep-file-head" title={group.file}>
                <Icon name="file" />
                <span className="grep-file-name">{baseName(group.file)}</span>
                <span className="grep-file-dir">{group.file.slice(0, group.file.length - baseName(group.file).length).replace(/\/$/, '')}</span>
                <span className="grep-count">{group.matches.length}</span>
              </div>
              {group.matches.map(m => {
                const i = ++n
                const selected = i === index
                return (
                  <div
                    key={`${m.file}:${m.line}`}
                    id={`grep-${i}`}
                    role="option"
                    aria-selected={selected}
                    className={`search-result grep-line${selected ? ' selected' : ''}`}
                    onMouseMove={() => !selected && setAt(i)}
                    onClick={e => pick(m, (e.ctrlKey || e.metaKey) && mentions ? 'mention' : 'open')}
                  >
                    <span className="grep-no">{m.line}</span>
                    <LineText text={m.text} query={query} opts={opts} />
                  </div>
                )
              })}
            </div>
          ))}
          {!roots ? null : !root ? (
            <p className="search-none">No folder to search in.</p>
          ) : shown?.error ? (
            <p className="search-none">{shown.error}</p>
          ) : !query ? (
            <p className="search-none">Type to search the text of every file{roots.length > 1 ? ' of this repo' : ''}.</p>
          ) : shown && !rows.length ? (
            <p className="search-none">Nothing found.</p>
          ) : null}
        </div>
        <div className="search-foot">
          <span>↑↓ to move</span>
          <span>Enter to open at the line</span>
          {mentions && <span>Ctrl+Enter to name it in the prompt</span>}
          {result && query && (
            <span className={result.more ? 'grep-more' : undefined}>
              {result.more
                ? `The first ${MAX_GREP_MATCHES} lines, in ${groups.length} files: there are more`
                : `${rows.length} line${rows.length === 1 ? '' : 's'} in ${groups.length} file${groups.length === 1 ? '' : 's'}`}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}

/** A line found, its matches lit; a long one starts a little before its first match. */
function LineText({ text, query, opts }: { text: string; query: string; opts: GrepOptions }) {
  const ranges = matchRanges(text, query, opts)
  const indent = text.length - text.trimStart().length
  const first = ranges[0]?.[0] ?? indent
  const from = first - indent > 50 ? first - 20 : indent
  const parts: { text: string; on: boolean }[] = []
  let at = from
  for (const [a, b] of ranges) {
    if (b <= at) continue
    if (a > at) parts.push({ text: text.slice(at, a), on: false })
    parts.push({ text: text.slice(Math.max(a, at), b), on: true })
    at = b
  }
  parts.push({ text: text.slice(at), on: false })
  return (
    <span className="grep-text">
      {from > indent && '…'}
      {parts.map((p, i) => (p.on ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
    </span>
  )
}
