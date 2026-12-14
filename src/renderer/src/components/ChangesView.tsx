// A session's Changes view: what it changed in its folders, read from git there (src/main/changes.ts),
// so it shows the same for every agent. A bar picks the scope (uncommitted, one commit since the
// session's base, or the whole branch against the base), the files of that scope are listed on the
// left with their status and lines added and removed, and the picked file's diff is on the right, in
// Monaco's diff editor (side by side or inline, the unchanged stretches folded): its two whole texts
// come from main. A session over several repos picks the folder first. The main process watches the
// folders and sends the changes again as they change, so the view follows the session as it works;
// the diff shown is read again with them.
//
// Where the diff ends on the working tree (uncommitted, the whole branch), its right side is the
// file's own buffer of the Files view (src/renderer/src/files.ts), so an edit made here is the same
// edit: Ctrl+S saves it, the agent's writes come in or ask, and the file joins the session's Files
// view as soon as it holds unsaved edits, where closing it asks first. The Conversation view's edits
// keep their light line list (DiffLines.tsx): a narrow column of small hunks needs no editor each.

import { useEffect, useRef, useState } from 'react'
import { type ChangedFile, type ChangesScope, type FileTexts, filesOf, type FolderChanges, pickScope, totals } from '@shared/changes'
import type { PtyInfo } from '@shared/types'
import { type Buffer, holdBuffer, isUnsaved, keepOpen, loadBuffer, loadMonaco, rootsOf, saveBuffer, sessionOwner } from '../files'
import type { Monaco } from '../monaco'
import { api, errorText, useStore } from '../state'
import { ConflictBar } from './FilesView'

export function ChangesView({ info }: { info: PtyInfo }) {
  const data = useStore(s => (s.changes?.id === info.id ? s.changes.data : undefined))
  const [picked, setPicked] = useState<string>()
  if (data?.cloud) {
    return (
      <div className="changes">
        <div className="ch-empty">A cloud session works on claude.ai: its changes show here once it pushes a branch.</div>
      </div>
    )
  }
  if (!data) {
    return (
      <div className="changes">
        <div className="ch-empty">Reading the changes…</div>
      </div>
    )
  }
  const folder = data.folders.find(f => f.dir === picked) ?? data.folders[0]
  if (!folder) return <div className="changes" />
  return (
    <div className="changes">
      {data.folders.length > 1 && (
        <div className="ch-bar ch-repos">
          <span>Repo</span>
          <div className="segmented" role="tablist" aria-label="Repo">
            {data.folders.map(f => (
              <button
                key={f.dir}
                role="tab"
                aria-selected={f === folder}
                className={f === folder ? 'on' : ''}
                title={f.dir}
                onClick={() => setPicked(f.dir)}
              >
                {f.name}
              </button>
            ))}
          </div>
        </div>
      )}
      <FolderView key={folder.dir} info={info} folder={folder} worktree={info.kind === 'local-worktree'} />
    </div>
  )
}

/** One folder's changes: its scopes, its files, and the picked file's diff. */
function FolderView({ info, folder, worktree }: { info: PtyInfo; folder: FolderChanges; worktree: boolean }) {
  const [chosen, setChosen] = useState<ChangesScope>()
  // The file picked in each scope, by path: kept while the scope still has it.
  const [chosenFile, setChosenFile] = useState<Record<string, string>>({})
  if (folder.missing) return <div className="ch-empty">This folder is gone, or is not a git repo.</div>
  const scope = pickScope(folder, chosen)
  const files = filesOf(folder, scope)
  const file = files.find(f => f.path === chosenFile[scope]) ?? files[0]
  const commit = folder.commits.find(c => c.sha === scope)
  const sum = totals(files)
  const scopes: { id: ChangesScope; label: string; title: string; mono?: boolean }[] = [
    { id: 'work', label: `Uncommitted · ${folder.uncommitted.length}`, title: 'What is not committed yet, untracked files included' },
    ...folder.commits.map(c => ({ id: c.sha, label: c.short, title: c.subject, mono: true })),
    ...(folder.base ? [{ id: 'branch', label: `Whole branch vs ${folder.base.ref}`, title: `The working tree against ${folder.base.sha.slice(0, 7)}, where the session started` }] : []),
  ]
  return (
    <>
      <div className="ch-bar">
        <span className="ch-branch" title="The branch checked out">
          ⎇ {folder.branch ?? 'detached HEAD'}
        </span>
        {folder.base && (
          <span className="ch-base" title={folder.base.sha}>
            from {folder.base.ref}
          </span>
        )}
        <div className="segmented ch-scopes" role="tablist" aria-label="Scope">
          {scopes.map(s => (
            <button
              key={s.id}
              role="tab"
              aria-selected={s.id === scope}
              className={`${s.id === scope ? 'on' : ''}${s.mono ? ' mono' : ''}`}
              title={s.title}
              onClick={() => setChosen(s.id)}
            >
              {s.label}
            </button>
          ))}
        </div>
        {folder.moreCommits ? <span title="Only the newest commits are listed">+{folder.moreCommits} older</span> : null}
        <span className="spacer" />
        <span className="ch-sum">
          {files.length} file{files.length === 1 ? '' : 's'} · <span className="add">+{sum.add}</span> <span className="del">−{sum.del}</span>
        </span>
      </div>
      {commit && (
        <div className="ch-bar ch-commit">
          <span className="ch-sha">{commit.short}</span>
          <span className="ch-subject">{commit.subject}</span>
        </div>
      )}
      {files.length && file ? (
        <div className="ch-body">
          <nav className="ch-files" aria-label="Files">
            {files.map(f => (
              <FileRow key={f.path} file={f} on={f === file} onPick={() => setChosenFile(c => ({ ...c, [scope]: f.path }))} />
            ))}
          </nav>
          <Diff
            owner={sessionOwner(info.id)}
            dir={folder.dir}
            scope={scope}
            file={file}
            stamp={folder}
            read={() => api.changes.texts(info, folder.dir, scope, file.path, file.from)}
          />
        </div>
      ) : (
        <div className="ch-empty">
          {scope === 'work' ? `Nothing uncommitted in this ${worktree ? 'worktree' : 'checkout'}.` : 'No changes.'}
          {folder.commits.length ? '' : ' The session hasn’t committed anything yet.'}
        </div>
      )}
    </>
  )
}

const STATUS_LABEL: Record<string, string> = {
  M: 'Modified',
  A: 'Added',
  D: 'Deleted',
  R: 'Renamed',
  C: 'Copied',
  T: 'Type changed',
  U: 'Unmerged',
  '?': 'Untracked',
}

export function FileRow({ file, on, onPick }: { file: ChangedFile; on: boolean; onPick: () => void }) {
  const status = file.status === '?' ? 'U' : file.status
  return (
    <button className={`ch-file${on ? ' on' : ''}`} aria-current={on || undefined} title={file.from ? `${file.from} → ${file.path}` : file.path} onClick={onPick}>
      <span className={`ch-status s-${file.status === '?' ? 'new' : file.status}`} title={STATUS_LABEL[file.status] ?? file.status}>
        {status}
      </span>
      <span className="ch-path">{file.path}</span>
      <span className="ch-nums">
        {file.binary ? (
          'bin'
        ) : (
          <>
            <span className="add">+{file.add}</span> <span className="del">−{file.del}</span>
          </>
        )}
      </span>
    </button>
  )
}

type DiffEditor = ReturnType<Monaco['editor']['createDiffEditor']>
type Model = ReturnType<Monaco['editor']['createModel']>

/** Side by side or inline: the window's last pick, kept for the next start. */
const LAYOUT_KEY = 'corkboard.diffLayout'
function savedInline(): boolean {
  try {
    return localStorage.getItem(LAYOUT_KEY) === 'inline'
  } catch {
    return false
  }
}

/** Each diff model made here, a name of its own: Monaco keeps one model per URI. */
let models = 0

/**
 * The picked file's diff, its two texts read (`read`) when it, its scope or `stamp` change (the
 * folder's changes, sent again by the watch). One diff editor for the view, its models swapped as
 * the file changes. `owner` is the Files view an edit of the right side joins; a commit's diff (a
 * session's, or the History page's) is read only.
 */
export function Diff({
  owner,
  dir,
  scope,
  file,
  stamp,
  read,
}: {
  owner: string
  dir: string
  scope: ChangesScope
  file: ChangedFile
  stamp?: unknown
  read: () => Promise<FileTexts>
}) {
  const [texts, setTexts] = useState<{ key: string; texts?: FileTexts; error?: string }>()
  const [inline, setInline] = useState(savedInline)
  // The Files buffer of the file (none when it couldn't be read as text: the diff is read only then).
  const [buffer, setBuffer] = useState<{ key: string; buffer?: Buffer }>()
  const host = useRef<HTMLDivElement>(null)
  const diff = useRef<{ monaco: Monaco; editor: DiffEditor } | null>(null)
  // What the editor shows: the file's key, and its buffer when the right side is one.
  const showing = useRef<{ key: string; buffered?: Buffer } | null>(null)
  const [ready, setReady] = useState(false)
  const key = `${dir}\0${scope}\0${file.path}`
  const ref = { dir, file: file.path }
  const shown = texts?.key === key ? texts : undefined
  // The right side is the file on disk, in its Files buffer, when the scope ends on the working tree.
  const editable = !!shown?.texts?.workTree && shown.texts.modified !== null
  const loaded = buffer?.key === key ? buffer : undefined
  const conflict = useStore(s => s.fileConflicts.includes(`${dir}\0${file.path}`))
  const unsaved = useStore(s => s.unsaved.includes(`${dir}\0${file.path}`))
  // The read of the render that asked for it: a new function each render.
  const reader = useRef(read)
  reader.current = read

  useEffect(() => {
    let live = true
    reader.current().then(
      t => live && setTexts({ key, texts: t }),
      error => live && setTexts({ key, error: errorText(error) }),
    )
    return () => {
      live = false
    }
    // The folder's changes are a new object each time the watch sends them: the diff follows.
  }, [key, stamp])

  // The Files buffer of a file the diff lets you edit, held while it is shown.
  useEffect(() => {
    if (!editable) return
    const release = holdBuffer(ref)
    let live = true
    // Main reads only the folders it handed the window: the session's, asked for first.
    void rootsOf(owner)
      .then(() => loadBuffer(ref))
      .then(
        got => live && setBuffer({ key, buffer: 'buffer' in got ? got.buffer : undefined }),
        () => live && setBuffer({ key }),
      )
    return () => {
      live = false
      // Out of the editor before it is let go: a buffer no view holds is disposed, and Monaco
      // refuses to lose a model it still shows.
      const made = diff.current
      const model = made?.editor.getModel()
      if (made && model && isBufferModel(model.modified)) {
        made.editor.setModel(null)
        model.original.dispose()
        showing.current = null
      }
      release()
    }
  }, [key, editable])

  // The diff editor, made once Monaco is here.
  useEffect(() => {
    let disposed = false
    void loadMonaco().then(async monaco => {
      if (disposed || !host.current) return
      const { EDITOR_OPTIONS, monoFont } = await import('../monaco')
      const editor = monaco.editor.createDiffEditor(host.current, {
        ...EDITOR_OPTIONS,
        fontFamily: monoFont(),
        renderSideBySide: !savedInline(),
        originalEditable: false,
        readOnly: true,
        hideUnchangedRegions: { enabled: true },
        ignoreTrimWhitespace: false,
        renderOverviewRuler: true,
        minimap: { enabled: false },
      })
      diff.current = { monaco, editor }
      setReady(true)
    })
    return () => {
      disposed = true
      const made = diff.current
      if (!made) return
      const model = made.editor.getModel()
      made.editor.setModel(null)
      made.editor.dispose()
      disposeOwn(model, null)
      diff.current = null
    }
  }, [])

  // The two texts in the editor: the start always a model of its own, the end the file's buffer
  // where it can be edited, else a model of its own too. The same file read again (the session
  // saved, committed) has its texts put in place, so the scroll and the caret stay.
  const buffered = editable ? loaded?.buffer : undefined
  useEffect(() => {
    const made = diff.current
    const t = shown?.texts
    if (!made || !t || t.binary || t.large) return
    if (editable && !loaded) return
    const { monaco, editor } = made
    const before = editor.getModel()
    if (before && showing.current?.key === key && showing.current.buffered === buffered) {
      if (before.original.getValue() !== (t.original ?? '')) before.original.setValue(t.original ?? '')
      if (!buffered && before.modified.getValue() !== (t.modified ?? '')) before.modified.setValue(t.modified ?? '')
      return
    }
    const uri = (side: string) => monaco.Uri.parse(`corkboard-diff:/${++models}/${side}/${file.path}`)
    const original = monaco.editor.createModel(t.original ?? '', undefined, uri('original'))
    const modified = buffered?.model ?? monaco.editor.createModel(t.modified ?? '', undefined, uri('modified'))
    editor.setModel({ original, modified })
    editor.updateOptions({ readOnly: !buffered })
    showing.current = { key, buffered }
    disposeOwn(before, buffered?.model ?? null)
  }, [ready, shown, buffered])

  // Ctrl+S on the right side saves the file; an edit there puts it among the session's open files.
  useEffect(() => {
    const made = diff.current
    if (!made || !buffered) return
    const right = made.editor.getModifiedEditor()
    const { KeyMod, KeyCode } = made.monaco
    const save = right.addAction({ id: 'corkboard.save', label: 'Save', keybindings: [KeyMod.CtrlCmd | KeyCode.KeyS], run: () => void saveBuffer(buffered) })
    const edits = right.onDidChangeModelContent(() => isUnsaved(buffered) && keepOpen(owner, buffered.ref))
    return () => {
      save.dispose()
      edits.dispose()
    }
  }, [ready, buffered])

  useEffect(() => {
    diff.current?.editor.updateOptions({ renderSideBySide: !inline })
    try {
      localStorage.setItem(LAYOUT_KEY, inline ? 'inline' : 'side')
    } catch {
      /* private storage: the pick holds while the app runs */
    }
  }, [inline, ready])

  const t = shown?.texts
  const note = shown?.error ?? (t?.binary ? 'A binary file: no lines to show.' : t?.large ? 'This file is too large to diff here.' : undefined)
  return (
    <div className="ch-diff" aria-label={`Diff of ${file.path}`}>
      <div className="ch-diff-head">
        <span className="ch-diff-path">{file.from ? `${file.from} → ${file.path}` : file.path}</span>
        {buffered && <span className="ch-diff-hint">{unsaved ? 'Not saved: Ctrl+S saves it' : 'Editable: the file on disk'}</span>}
        {buffered && unsaved && (
          <button className="ghost small" onClick={() => void saveBuffer(buffered)}>
            Save
          </button>
        )}
        <span className="spacer" />
        <div className="segmented ch-layout" role="tablist" aria-label="Diff layout">
          <button role="tab" aria-selected={!inline} className={inline ? '' : 'on'} onClick={() => setInline(false)}>
            Side by side
          </button>
          <button role="tab" aria-selected={inline} className={inline ? 'on' : ''} onClick={() => setInline(true)}>
            Inline
          </button>
        </div>
      </div>
      {buffered && conflict && <ConflictBar buffer={buffered} />}
      {note && <div className="ch-note">{note}</div>}
      <div className="ch-monaco" ref={host} hidden={!!note} />
    </div>
  )
}

/** Disposes the models a diff showed, but never the Files buffer (`keep`), which outlives it. */
function disposeOwn(model: { original: Model; modified: Model } | null, keep: Model | null) {
  if (!model) return
  model.original.dispose()
  if (model.modified !== keep && !isBufferModel(model.modified)) model.modified.dispose()
}

/** Whether a model is a Files buffer's (a `file:` URI), which the buffers dispose themselves. */
function isBufferModel(model: Model): boolean {
  return model.uri.scheme === 'file'
}
