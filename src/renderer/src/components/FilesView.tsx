// The Files view: files of a folder open in a code editor (Monaco), for reading and the odd edit by
// hand. A session has one, beside its Conversation, Changes and Terminal, over its own folder (its
// worktree, for a worktree session); a project has one in its Files tab, over its board's code repo.
// A folder with several repos (a session given more than one, a board with several) has a switch.
//
// Files come in by Ctrl+P (FilePicker.tsx), from a search of their text, Ctrl+Shift+F
// (FindInFiles.tsx), or from the file tree on the left (FileTree.tsx), and are tabs along the view's top, an unsaved one marked. The editor saves on
// Ctrl+S, keeps unsaved edits while another file, view or tab is shown, and asks before a close
// would lose them. A file the agent changes on disk is followed: taken in at once while nothing is
// unsaved, else a bar asks which to keep and can show the two side by side (src/renderer/src/files.ts
// does the work; this draws it).

import { type ReactNode, useEffect, useRef, useState } from 'react'
import { baseName, type FileContent, type FileRoot } from '@shared/files'
import {
  type Buffer,
  canMention,
  closeFile,
  fileKey,
  filesBoardOf,
  isUnsaved,
  keepMine,
  loadBuffer,
  loadMonaco,
  onReveal,
  mentionInPrompt,
  parseOwner,
  projectOwner,
  rootsOf,
  saveBuffer,
  setRoot,
  showOpenFile,
  takeReveal,
  takeTheirs,
  togglePicker,
} from '../files'
import type { Monaco } from '../monaco'
import { actions, errorText, type FileRef, useStore } from '../state'
import { useWheelSideways } from '../wheelSideways'
import { FileTree } from './FileTree'
import { HistoryView } from './HistoryView'
import { Icon } from './Icon'

type Editor = ReturnType<Monaco['editor']['create']>
type DiffEditor = ReturnType<Monaco['editor']['createDiffEditor']>
type ViewState = ReturnType<Editor['saveViewState']>

/** Where each file was scrolled to and where its caret was, kept across views and their remounts. */
const viewStates = new Map<string, ViewState>()

/** The folders a view opens: asked of main when it shows, and again when its project's board changes. */
function useRoots(owner: string): FileRoot[] | null {
  const o = parseOwner(owner)
  const board = useStore(s => ('project' in o ? filesBoardOf(s, o.project) : undefined))
  const [roots, setRoots] = useState<FileRoot[] | null>(null)
  useEffect(() => {
    let live = true
    rootsOf(owner).then(
      r => live && setRoots(r),
      () => live && setRoots([]),
    )
    return () => {
      live = false
    }
  }, [owner, board])
  return roots
}

export function FilesView({ owner, lead }: { owner: string; lead?: ReactNode }) {
  const roots = useRoots(owner)
  const view = useStore(s => s.fileViews[owner])
  const unsaved = useStore(s => s.unsaved)
  const conflicts = useStore(s => s.fileConflicts)
  const showTree = useStore(s => s.filesTree)
  const tabs = useRef<HTMLDivElement>(null)
  useWheelSideways(tabs)
  const root = roots?.find(r => r.dir === view?.root) ?? roots?.[0]
  const active = view?.open[Math.min(view.active, view.open.length - 1)]
  const nameOf = (ref: FileRef) => {
    const repo = roots && roots.length > 1 ? roots.find(r => r.dir === ref.dir)?.name : undefined
    return repo ? `${repo}: ${ref.file}` : ref.file
  }

  if (roots && !roots.length) {
    return (
      <div className="files-view">
        {lead && <div className="files-bar">{lead}</div>}
        <div className="files-empty">{'project' in parseOwner(owner) ? 'This board has no code repo on this machine: set one in its settings.' : 'This session has no folder here.'}</div>
      </div>
    )
  }
  return (
    <div className="files-view">
      <div className="files-bar">
        {lead}
        {roots && roots.length > 1 && (
          <div className="segmented files-roots" role="tablist" aria-label="Repo">
            {roots.map(r => (
              <button key={r.dir} role="tab" aria-selected={r === root} className={r === root ? 'on' : ''} title={r.dir} onClick={() => setRoot(owner, r.dir)}>
                {r.name}
              </button>
            ))}
          </div>
        )}
        <div className="files-tabs" role="tablist" aria-label="Open files" ref={tabs}>
          {view?.open.map((ref, i) => {
            const key = fileKey(ref)
            const on = ref === active
            const dirty = unsaved.includes(key)
            return (
              <div
                key={key}
                role="tab"
                aria-selected={on}
                className={`files-tab${on ? ' on' : ''}${dirty ? ' unsaved' : ''}${conflicts.includes(key) ? ' conflict' : ''}`}
                title={`${ref.dir}/${ref.file}${dirty ? '\nNot saved' : ''}`}
                onClick={() => showOpenFile(owner, i)}
                onMouseDown={e => e.button === 1 && e.preventDefault()}
                onAuxClick={e => e.button === 1 && void closeFile(owner, ref)}
              >
                <span className="files-tab-name">{baseName(ref.file)}</span>
                <button
                  className="files-tab-close"
                  aria-label={dirty ? `Close ${baseName(ref.file)} (not saved)` : `Close ${baseName(ref.file)}`}
                  onClick={e => {
                    e.stopPropagation()
                    void closeFile(owner, ref)
                  }}
                >
                  <span className="dot" aria-hidden>
                    ●
                  </span>
                  <span className="x" aria-hidden>
                    ×
                  </span>
                </button>
              </div>
            )
          })}
        </div>
        <span className="spacer" />
        <button
          className={`ghost small files-tree-toggle${showTree ? ' on' : ''}`}
          aria-pressed={showTree}
          title={showTree ? 'Hides the file tree' : 'Shows the file tree, beside the editor'}
          onClick={() => useStore.setState({ filesTree: !showTree })}
        >
          <Icon name="sidebar" /> Tree
        </button>
        <button className="ghost small" title="Opens a file of this folder by its name (Ctrl+P)" onClick={() => togglePicker('files')}>
          Open file… <kbd>Ctrl+P</kbd>
        </button>
        <button className="ghost small" title="Searches the text of this folder's files (Ctrl+Shift+F)" onClick={() => togglePicker('grep')}>
          Find in files… <kbd>Ctrl+Shift+F</kbd>
        </button>
      </div>
      <div className="files-body">
        {showTree && root && <FileTree owner={owner} root={root} active={active} />}
        {active ? (
          <EditorPane key={owner} owner={owner} file={active} path={nameOf(active)} />
        ) : (
          <div className="files-empty">
            <p>
              {showTree ? 'Pick a file in the tree, or ' : ''}
              <kbd>Ctrl+P</kbd> {showTree ? 'to open' : 'opens'} a file of {root ? <b title={root.dir}>{root.name}</b> : 'this folder'} by its name.
            </p>
            <button onClick={() => togglePicker('files')}>Open a file…</button>
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * A project's Files tab, filling the main area: its Files page (the Files view over the code repo
 * of its board) or its History page (the commits of that repo's branch, HistoryView.tsx), switched
 * at the start of either one's bar.
 */
export function ProjectFiles({ projectId }: { projectId: string }) {
  const name = useStore(s => s.projects.find(p => p.id === projectId)?.name)
  const page = useStore(s => s.projectPages[projectId] ?? 'files')
  const lead = (
    <div className="segmented files-pages" role="tablist" aria-label="Page">
      {(['files', 'history'] as const).map(p => (
        <button key={p} role="tab" aria-selected={p === page} className={p === page ? 'on' : ''} onClick={() => actions.showProjectPage(projectId, p)}>
          {p === 'files' ? 'Files' : 'History'}
        </button>
      ))}
    </div>
  )
  return (
    <section className="files-page" aria-label={`${page === 'files' ? 'Files' : 'History'}: ${name ?? projectId}`}>
      {page === 'files' ? <FilesView owner={projectOwner(projectId)} lead={lead} /> : <HistoryView projectId={projectId} lead={lead} />}
    </section>
  )
}

/** The editor, showing the view's active file: one Monaco editor kept while the files change under it. */
function EditorPane({ owner, file, path }: { owner: string; file: FileRef; path: string }) {
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<Editor | null>(null)
  const shown = useRef<Buffer | null>(null)
  const [loaded, setLoaded] = useState<{ key: string; buffer?: Buffer; content?: FileContent; error?: string }>()
  const [diffing, setDiffing] = useState(false)
  const key = fileKey(file)
  const conflict = useStore(s => s.fileConflicts.includes(key))
  const unsaved = useStore(s => s.unsaved.includes(key))
  const current = loaded?.key === key ? loaded : undefined
  // The editor's own actions read these as they are when they run.
  const now = useRef({ owner, file })
  now.current = { owner, file }

  // The editor, made once Monaco is here, with its own keys.
  useEffect(() => {
    let disposed = false
    void loadMonaco().then(async monaco => {
      if (disposed || !host.current) return
      const { EDITOR_OPTIONS, monoFont } = await import('../monaco')
      const made = monaco.editor.create(host.current, { ...EDITOR_OPTIONS, fontFamily: monoFont(), model: null })
      const { KeyMod, KeyCode } = monaco
      made.addAction({
        id: 'corkboard.save',
        label: 'Save',
        keybindings: [KeyMod.CtrlCmd | KeyCode.KeyS],
        run: () => void (shown.current && saveBuffer(shown.current)),
      })
      made.addAction({ id: 'corkboard.open', label: 'Open a file…', keybindings: [KeyMod.CtrlCmd | KeyCode.KeyP], run: () => togglePicker('files') })
      made.addAction({
        id: 'corkboard.find',
        label: 'Find in files…',
        keybindings: [KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyF],
        run: ed => {
          // A selection on one line is what is looked for, as in VS Code.
          const sel = ed.getSelection()
          const text = sel && !sel.isEmpty() && sel.startLineNumber === sel.endLineNumber ? ed.getModel()?.getValueInRange(sel) : undefined
          togglePicker('grep', text)
        },
      })
      if (canMention(owner)) {
        made.addAction({
          id: 'corkboard.mention',
          label: 'Mention in the prompt',
          contextMenuGroupId: 'navigation',
          contextMenuOrder: 0,
          run: ed => {
            const sel = ed.getSelection()
            const lines = sel && !sel.isEmpty() ? { from: sel.startLineNumber, to: sel.endColumn === 1 && sel.endLineNumber > sel.startLineNumber ? sel.endLineNumber - 1 : sel.endLineNumber } : undefined
            mentionInPrompt(now.current.owner, now.current.file, lines)
          },
        })
      }
      editor.current = made
      if (shown.current) attach(made, shown.current)
    })
    return () => {
      disposed = true
      const made = editor.current
      if (made && shown.current) viewStates.set(fileKey(shown.current.ref), made.saveViewState())
      made?.dispose()
      editor.current = null
    }
  }, [owner])

  // The file's buffer, read when it changes.
  useEffect(() => {
    let live = true
    setDiffing(false)
    loadBuffer(file).then(
      got => live && setLoaded({ key, ...got }),
      error => live && setLoaded({ key, error: errorText(error) }),
    )
    return () => {
      live = false
    }
  }, [key])

  // A line asked for in the file already shown (a search result in it): the editor goes there.
  useEffect(
    () =>
      onReveal(ref => {
        if (editor.current && shown.current && fileKey(ref) === fileKey(shown.current.ref)) attach(editor.current, shown.current)
      }),
    [],
  )

  // The buffer in the editor.
  useEffect(() => {
    const buffer = current?.buffer ?? null
    const made = editor.current
    if (made && shown.current && shown.current !== buffer) viewStates.set(fileKey(shown.current.ref), made.saveViewState())
    shown.current = buffer
    if (made && buffer) attach(made, buffer)
    else if (made) made.setModel(null)
  }, [current?.buffer])

  const buffer = current?.buffer
  return (
    <div className="files-editor" aria-label={`Editor: ${path}`}>
      {buffer && conflict && <ConflictBar buffer={buffer} diffing={diffing} onDiff={setDiffing} />}
      {buffer && unsaved && !conflict && (
        <div className="files-note">
          <span>Not saved</span>
          <button className="ghost small" onClick={() => void saveBuffer(buffer)}>
            Save <kbd>Ctrl+S</kbd>
          </button>
        </div>
      )}
      {current?.error && <div className="files-empty">{current.error}</div>}
      {current?.content && <div className="files-empty">{contentNote(current.content)}</div>}
      {/* Kept laid out while a file loads, so the editor never measures itself at no size. */}
      <div className="files-monaco" ref={host} hidden={!!current?.content || !!current?.error || (conflict && diffing)} data-file={file.file} />
      {buffer && conflict && diffing && <ConflictDiff buffer={buffer} />}
    </div>
  )
}

/** Shows a buffer in the editor, where it was left (or at the line a search asked for). */
function attach(editor: Editor, buffer: Buffer) {
  if (editor.getModel() !== buffer.model) {
    editor.setModel(buffer.model)
    const state = viewStates.get(fileKey(buffer.ref))
    if (state) editor.restoreViewState(state)
  }
  const line = takeReveal(buffer.ref)
  if (line) editor.setPosition({ lineNumber: line, column: 1 })
  // Scrolled once the editor has its size: a view just shown measures none until it is laid out.
  requestAnimationFrame(() => {
    if (editor.getModel() !== buffer.model) return
    editor.layout()
    if (line) editor.revealLineInCenter(line)
    editor.focus()
  })
}

function contentNote(content: FileContent): string {
  if (content.kind === 'binary') return 'A binary file: the editor opens text files only.'
  if (content.kind === 'large') return `This file is too large to edit here (${(content.size / 1024 / 1024).toFixed(1)} MB).`
  if (content.kind === 'missing') return 'This file is not there any more.'
  return ''
}

/**
 * The question a file changed on disk under unsaved edits asks; the Changes view's diff asks it
 * too, with no diff of its own to show (`onDiff` left out).
 */
export function ConflictBar({ buffer, diffing = false, onDiff }: { buffer: Buffer; diffing?: boolean; onDiff?: (on: boolean) => void }) {
  const gone = buffer.theirs === null
  const done = () => onDiff?.(false)
  return (
    <div className="files-note conflict" role="alert">
      <span>{gone ? 'This file was deleted on disk while you edited it.' : 'This file changed on disk while you edited it.'}</span>
      <span className="spacer" />
      <button
        className="ghost small"
        title={gone ? 'Keeps your text: saving writes the file again' : 'Keeps your edits: saving writes over the change on disk'}
        onClick={() => {
          keepMine(buffer)
          done()
        }}
      >
        Keep mine
      </button>
      {!gone && (
        <>
          <button
            className="ghost small"
            title="Takes the file as it is on disk (an undo brings your edits back)"
            onClick={() => {
              takeTheirs(buffer)
              done()
            }}
          >
            Take theirs
          </button>
          {onDiff && (
            <button className={`ghost small${diffing ? ' on' : ''}`} onClick={() => onDiff(!diffing)}>
              {diffing ? 'Hide the diff' : 'Show the diff'}
            </button>
          )}
        </>
      )}
    </div>
  )
}

/** The disk's text beside the edits, the edits still editable, while a conflict is looked at. */
function ConflictDiff({ buffer }: { buffer: Buffer }) {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let diff: DiffEditor | null = null
    let original: { dispose(): void } | null = null
    let disposed = false
    void loadMonaco().then(async monaco => {
      if (disposed || !host.current) return
      const { EDITOR_OPTIONS, monoFont } = await import('../monaco')
      const theirs = monaco.editor.createModel(buffer.theirs ?? '', buffer.model.getLanguageId())
      original = theirs
      diff = monaco.editor.createDiffEditor(host.current, { ...EDITOR_OPTIONS, fontFamily: monoFont(), originalEditable: false, renderSideBySide: true })
      diff.setModel({ original: theirs, modified: buffer.model })
    })
    return () => {
      disposed = true
      diff?.setModel(null)
      diff?.dispose()
      original?.dispose()
    }
  }, [buffer])
  return (
    <div className="files-diff">
      <div className="files-diff-head">
        <span>On disk</span>
        <span>Yours</span>
      </div>
      <div className="files-monaco" ref={host} />
    </div>
  )
}
