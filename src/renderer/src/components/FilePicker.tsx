// Ctrl+P: a file of the folder in front, found by its name over the window, the way VS Code's quick
// open finds one (Ctrl+Shift+F, its twin for the files' text, is FindInFiles.tsx). The folder is that of the Files view in front (`ownerInFront`): the session's, or
// its project's code repo; a view over several repos lists the one it has picked, and a switch
// here picks another. The files are `git ls-files` there, matched fuzzily (`matchFiles`).
//
// Enter opens the file in that Files view; Ctrl+Enter names it in the session's prompt instead
// (`@path`), for a session's view. Like Search everywhere, the field keeps the focus, and the arrows
// move through the results.

import { useEffect, useMemo, useRef, useState } from 'react'
import { baseName, type FileRoot, matchFiles } from '@shared/files'
import { canMention, mentionInPrompt, openFile, parseOwner, rootsOf, setRoot, togglePicker } from '../files'
import { api, errorText, useStore } from '../state'
import { FindInFiles } from './FindInFiles'
import { Icon } from './Icon'
import { Lightbox } from './Lightbox'

/** Each folder's files as last listed, for the picker to open on at once while it lists them again. */
const listed = new Map<string, string[]>()

/** The pickers, while one is open (Ctrl+P's, or Ctrl+Shift+F's search), and an image file opened from them. */
export function FilePicker() {
  const picker = useStore(s => s.picker)
  const image = useStore(s => s.fileImage)
  return (
    <>
      {picker?.kind === 'files' && <Picker key={picker.owner} owner={picker.owner} />}
      {picker?.kind === 'grep' && <FindInFiles key={picker.owner} owner={picker.owner} seed={picker.seed} />}
      {image && <Lightbox images={[image]} start={0} onClose={() => useStore.setState({ fileImage: null })} />}
    </>
  )
}

/**
 * The pickers' keys, in a window with sessions or boards: Ctrl+P for a file, Ctrl+Shift+F to search
 * the files' text. A terminal keeps its keys (Ctrl+P is a shell's previous line), as it does Ctrl+K,
 * and a dialog keeps the window.
 */
export function usePickerKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return
      const letter = e.key.toLowerCase()
      const kind = !e.shiftKey && letter === 'p' ? 'files' : e.shiftKey && letter === 'f' ? 'grep' : null
      if (!kind) return
      if (useStore.getState().modal || (e.target as Element | null)?.closest?.('.xterm-host')) return
      e.preventDefault()
      togglePicker(kind)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

/** The folders a picker can look in, and the one it does: the view's own pick, else the first. */
export function usePickerRoot(owner: string): { roots: FileRoot[] | null; root: FileRoot | undefined } {
  const [roots, setRoots] = useState<FileRoot[] | null>(null)
  const picked = useStore(s => s.fileViews[owner]?.root)
  useEffect(() => {
    void rootsOf(owner).then(setRoots, () => setRoots([]))
  }, [owner])
  return { roots, root: roots?.find(r => r.dir === picked) ?? roots?.[0] }
}

/** The switch between the repos of a view over several, under a picker's field. */
export function RootSwitch({ owner, roots, root }: { owner: string; roots: FileRoot[] | null; root: FileRoot | undefined }) {
  if (!roots || roots.length < 2) return null
  return (
    <div className="picker-roots segmented" role="tablist" aria-label="Repo">
      {roots.map(r => (
        <button
          key={r.dir}
          role="tab"
          aria-selected={r === root}
          className={r === root ? 'on' : ''}
          title={r.dir}
          onMouseDown={e => e.preventDefault()}
          onClick={() => setRoot(owner, r.dir)}
        >
          {r.name}
        </button>
      ))}
    </div>
  )
}

function Picker({ owner }: { owner: string }) {
  const { roots, root } = usePickerRoot(owner)
  const [files, setFiles] = useState<{ dir: string; list: string[]; error?: string }>()
  const [query, setQuery] = useState('')
  const [at, setAt] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const mentions = canMention(owner)
  const session = useStore(s => {
    const o = parseOwner(owner)
    return 'session' in o ? s.terminals.find(t => t.id === o.session)?.title : undefined
  })

  useEffect(() => {
    if (!root) return
    const dir = root.dir
    const known = listed.get(dir)
    setFiles(known ? { dir, list: known } : undefined)
    let live = true
    api.files.list(dir).then(
      list => {
        listed.set(dir, list)
        if (live) setFiles({ dir, list })
      },
      error => live && setFiles({ dir, list: [], error: errorText(error) }),
    )
    return () => {
      live = false
    }
  }, [root?.dir])

  const shown = files && files.dir === root?.dir ? files : undefined
  const matches = useMemo(() => (shown ? matchFiles(shown.list, query) : []), [shown, query])
  const current = matches[Math.min(at, matches.length - 1)]

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [at, query])

  const close = () => useStore.setState({ picker: null })
  const pick = (path: string | undefined, how: 'open' | 'mention') => {
    if (!path || !root) return
    close()
    const ref = { dir: root.dir, file: path }
    if (how === 'mention') mentionInPrompt(owner, ref)
    else void openFile(owner, ref)
  }

  return (
    <div className="search-scrim" onMouseDown={e => e.target === e.currentTarget && close()}>
      <div className="search-palette file-picker" role="dialog" aria-label="Open a file">
        <div className="search-input">
          <Icon name="search" />
          <input
            autoFocus
            role="combobox"
            aria-expanded
            aria-controls="file-results"
            aria-activedescendant={current ? `file-${at}` : undefined}
            aria-label="File name"
            placeholder={root ? `Open a file of ${root.name}` : 'Open a file'}
            spellCheck={false}
            value={query}
            onChange={e => {
              setQuery(e.target.value)
              setAt(0)
            }}
            onKeyDown={e => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                const step = e.key === 'ArrowDown' ? 1 : -1
                setAt(i => (matches.length ? (Math.min(i, matches.length - 1) + step + matches.length) % matches.length : 0))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                pick(current?.path, (e.ctrlKey || e.metaKey) && mentions ? 'mention' : 'open')
              } else if (e.key === 'Escape') {
                close()
              } else return
              e.stopPropagation()
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <RootSwitch owner={owner} roots={roots} root={root} />
        <div className="search-results" id="file-results" role="listbox" aria-label="Files" ref={list}>
          {matches.map((m, i) => {
            const cut = m.path.lastIndexOf('/') + 1
            const selected = i === Math.min(at, matches.length - 1)
            return (
              <div
                key={m.path}
                id={`file-${i}`}
                role="option"
                aria-selected={selected}
                className={`search-result${selected ? ' selected' : ''}`}
                onMouseMove={() => !selected && setAt(i)}
                onClick={e => pick(m.path, (e.ctrlKey || e.metaKey) && mentions ? 'mention' : 'open')}
              >
                <span className="search-icon">
                  <Icon name="file" />
                </span>
                <span className="search-label">
                  <Marked text={baseName(m.path)} at={m.at} from={cut} />
                </span>
                {cut > 0 && (
                  <span className="search-where">
                    <Marked text={m.path.slice(0, cut - 1)} at={m.at} from={0} />
                  </span>
                )}
              </div>
            )
          })}
          {!roots || (root && !shown) ? (
            <p className="search-none">Listing the files…</p>
          ) : !root ? (
            <p className="search-none">No folder to open files in.</p>
          ) : shown?.error ? (
            <p className="search-none">{shown.error}</p>
          ) : (
            !matches.length && <p className="search-none">No file matches.</p>
          )}
        </div>
        <div className="search-foot">
          <span>↑↓ to move</span>
          <span>Enter to open</span>
          {mentions && <span title={session}>Ctrl+Enter to name it in the prompt</span>}
          {shown && <span>{shown.list.length} files</span>}
        </div>
      </div>
    </div>
  )
}

/** Text with the letters a match found (indexes into the whole path, `from` where this text starts) in bold. */
export function Marked({ text, at, from }: { text: string; at: number[]; from: number }) {
  const marks = new Set(at.filter(i => i >= from && i < from + text.length).map(i => i - from))
  if (!marks.size) return <>{text}</>
  const parts: { text: string; on: boolean }[] = []
  for (let i = 0; i < text.length; i++) {
    const on = marks.has(i)
    const last = parts[parts.length - 1]
    if (last && last.on === on) last.text += text[i]
    else parts.push({ text: text[i], on })
  }
  return (
    <>
      {parts.map((p, i) => (p.on ? <b key={i}>{p.text}</b> : <span key={i}>{p.text}</span>))}
    </>
  )
}
