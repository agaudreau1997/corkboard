// A session's Changes view: what it changed in its folders, read from git there (src/main/changes.ts),
// so it shows the same for every agent. A bar picks the scope (uncommitted, one commit since the
// session's base, or the whole branch against the base), the files of that scope are listed on the
// left with their status and lines added and removed, and the picked file's diff is on the right,
// with its line numbers in the old file and the new. A session over several repos picks the folder
// first. The main process watches the folders and sends the changes again as they change, so the
// view follows the session as it works; the diff shown is read again with them.

import { useEffect, useState } from 'react'
import { type ChangedFile, type ChangesScope, type FileDiff, filesOf, type FolderChanges, pickScope, totals } from '@shared/changes'
import type { PtyInfo } from '@shared/types'
import { api, errorText, useStore } from '../state'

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
          <Diff info={info} folder={folder} scope={scope} file={file} />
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

function FileRow({ file, on, onPick }: { file: ChangedFile; on: boolean; onPick: () => void }) {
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

/** The picked file's diff, read when it, its scope or the folder's changes change. */
function Diff({ info, folder, scope, file }: { info: PtyInfo; folder: FolderChanges; scope: ChangesScope; file: ChangedFile }) {
  const [diff, setDiff] = useState<{ key: string; diff?: FileDiff; error?: string }>()
  const key = `${folder.dir}\0${scope}\0${file.path}`
  useEffect(() => {
    let live = true
    api.changes
      .diff(info, folder.dir, scope, file.path, file.from)
      .then(
        d => live && setDiff({ key, diff: d }),
        error => live && setDiff({ key, error: errorText(error) }),
      )
    return () => {
      live = false
    }
    // The folder's changes are a new object each time the watch sends them: the diff follows.
  }, [key, folder])
  const shown = diff?.key === key ? diff : undefined
  return (
    <div className="ch-diff" aria-label={`Diff of ${file.path}`}>
      <div className="ch-diff-head">{file.from ? `${file.from} → ${file.path}` : file.path}</div>
      {shown?.error && <div className="ch-note">{shown.error}</div>}
      {shown?.diff?.binary && <div className="ch-note">A binary file: no lines to show.</div>}
      {shown?.diff && !shown.diff.binary && !shown.diff.lines.length && <div className="ch-note">No lines changed.</div>}
      {shown?.diff?.lines.map((l, i) => (
        <div key={i} className={`ln d-${l.kind}`}>
          <span className="no">{l.old ?? ''}</span>
          <span className="no">{l.new ?? ''}</span>
          <span className="tx">
            {l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : l.kind === 'ctx' ? ' ' : ''}
            {l.text}
          </span>
        </div>
      ))}
      {shown?.diff?.truncated && <div className="ch-note">Only the first lines are shown.</div>}
    </div>
  )
}
