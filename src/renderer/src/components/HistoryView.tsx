// The History page of a project's Files tab: the commits of the branch its code repo's main
// checkout has checked out (the branch the status bar names), newest first, read from git in main
// (src/main/history.ts). A commit no remote has yet is marked, as are the branches and tags at it
// and the cards its `Card:` trailers name (a click shows the card). The commit picked shows its
// message, its files and the picked file's diff, in the Changes view's diff editor, read only.
//
// It follows the repo through the status bar's watch: a commit, a pull, a push or a switch of
// branch changes the status the bar shows, and the page reads the history again. A board with
// several code repos picks one, as its Files page does. Older commits come a page at a time.

import { type ReactNode, useEffect, useMemo, useState } from 'react'
import type { ChangedFile } from '@shared/changes'
import type { FileRoot } from '@shared/files'
import type { HistoryCommit } from '@shared/history'
import { filesBoardOf, projectOwner, rootsOf } from '../files'
import { actions, api, errorText, localTime, projectIdOf, useStore } from '../state'
import { Diff, FileRow } from './ChangesView'

type Loaded = { key: string; repo: string; commits: HistoryCommit[]; more: boolean; branch?: string; error?: string }

export function HistoryView({ projectId, lead }: { projectId: string; lead?: ReactNode }) {
  const board = useStore(s => filesBoardOf(s, projectId))
  const [roots, setRoots] = useState<FileRoot[] | null>(null)
  useEffect(() => {
    let live = true
    rootsOf(projectOwner(projectId)).then(
      r => live && setRoots(r),
      () => live && setRoots([]),
    )
    return () => {
      live = false
    }
  }, [projectId, board])
  const picked = useStore(s => s.historyRepos[projectId])
  const root = roots?.find(r => r.name === picked) ?? roots?.[0]
  const repo = root?.name
  // Where the repo stands, as the status bar reads it: a new HEAD, branch or push reads again.
  const stamp = useStore(s => {
    const status = s.repo && s.repo.path === board ? s.repo.statuses.find(r => r.name === repo) : undefined
    return status ? [status.branch, status.head, status.ahead, status.upstream].join('\0') : ''
  })
  // The repo the page shows, and where it stood when read: the list read for a repo stays while it
  // is read again (a commit, a push), so the commit picked and its diff stay in place.
  const which = `${board}\0${repo}`
  const key = `${which}\0${stamp}`
  const [loaded, setLoaded] = useState<Loaded>()
  const [loadingMore, setLoadingMore] = useState(false)
  const [chosen, setChosen] = useState<string>()

  useEffect(() => {
    if (!board || !repo) return
    let live = true
    api.git.history(board, repo).then(
      h => live && setLoaded({ key, repo: which, ...h }),
      error => live && setLoaded({ key, repo: which, commits: [], more: false, error: errorText(error) }),
    )
    return () => {
      live = false
    }
  }, [key])

  const shown = loaded?.repo === which ? loaded : undefined
  const commit = shown?.commits.find(c => c.sha === chosen) ?? shown?.commits[0]

  const more = async () => {
    if (!board || !repo || !shown) return
    setLoadingMore(true)
    try {
      const page = await api.git.history(board, repo, shown.commits.length)
      setLoaded(l => (l?.key === key ? { ...l, commits: [...l.commits, ...page.commits], more: page.more } : l))
    } catch (error) {
      actions.toast(errorText(error), 'error')
    } finally {
      setLoadingMore(false)
    }
  }

  const bar = (
    <div className="files-bar history-bar">
      {lead}
      {roots && roots.length > 1 && (
        <div className="segmented files-roots" role="tablist" aria-label="Repo">
          {roots.map(r => (
            <button
              key={r.dir}
              role="tab"
              aria-selected={r === root}
              className={r === root ? 'on' : ''}
              title={r.dir}
              onClick={() => useStore.setState(s => ({ historyRepos: { ...s.historyRepos, [projectId]: r.name } }))}
            >
              {r.name}
            </button>
          ))}
        </div>
      )}
      {shown && (
        <span className="history-branch" title={shown.branch ? 'The branch checked out' : 'HEAD is detached'}>
          ⎇ {shown.branch ?? 'detached HEAD'}
        </span>
      )}
      <span className="spacer" />
      {board && repo && (
        <button className="ghost small" title="Switch this checkout to another branch, or a new one" onClick={() => actions.openBranchPicker(board, repo)}>
          Switch branch…
        </button>
      )}
    </div>
  )

  if (roots && !roots.length) {
    return (
      <div className="files-view">
        {bar}
        <div className="files-empty">This board has no code repo on this machine: set one in its settings.</div>
      </div>
    )
  }
  return (
    <div className="files-view history-view">
      {bar}
      {!shown ? (
        <div className="ch-empty">Reading the history…</div>
      ) : shown.error ? (
        <div className="ch-empty">{shown.error}</div>
      ) : !shown.commits.length ? (
        <div className="ch-empty">No commit yet.</div>
      ) : (
        <div className="history-body">
          <nav className="history-commits" aria-label="Commits">
            {shown.commits.map(c => (
              <CommitRow key={c.sha} commit={c} on={c === commit} onPick={() => setChosen(c.sha)} />
            ))}
            {shown.more && (
              <button className="ghost small history-more" disabled={loadingMore} onClick={() => void more()}>
                {loadingMore ? 'Reading…' : 'Show older commits'}
              </button>
            )}
          </nav>
          {commit && board && repo && <CommitPane key={`${repo}\0${commit.sha}`} board={board} repo={repo} dir={root!.dir} commit={commit} />}
        </div>
      )}
    </div>
  )
}

function CommitRow({ commit, on, onPick }: { commit: HistoryCommit; on: boolean; onPick: () => void }) {
  return (
    <button className={`history-commit${on ? ' on' : ''}`} aria-current={on || undefined} title={commit.subject} onClick={onPick}>
      <span className="history-subject">
        {commit.unpushed && (
          <span className="history-unpushed" title="Not pushed yet: on no remote branch, as of the last fetch">
            ↑
          </span>
        )}
        {commit.subject}
      </span>
      <span className="history-meta">
        <span className="history-sha">{commit.short}</span>
        <span>{commit.author}</span>
        <span title={localTime(commit.date)}>{shortDate(commit.date)}</span>
        {commit.refs.map(r => (
          <span key={r} className="history-ref">
            {r}
          </span>
        ))}
      </span>
    </button>
  )
}

/** A commit's message, its files, and the picked file's diff. */
function CommitPane({ board, repo, dir, commit }: { board: string; repo: string; dir: string; commit: HistoryCommit }) {
  const [files, setFiles] = useState<{ list?: ChangedFile[]; error?: string }>({})
  const [chosen, setChosen] = useState<string>()
  useEffect(() => {
    let live = true
    api.git.commitChanges(board, repo, commit.sha).then(
      list => live && setFiles({ list }),
      error => live && setFiles({ error: errorText(error) }),
    )
    return () => {
      live = false
    }
  }, [board, repo, commit.sha])
  const file = files.list?.find(f => f.path === chosen) ?? files.list?.[0]
  const owner = projectOwner(projectIdOf(board))
  const sum = useMemo(() => (files.list ?? []).reduce((t, f) => ({ add: t.add + f.add, del: t.del + f.del }), { add: 0, del: 0 }), [files.list])

  return (
    <div className="history-detail">
      <div className="ch-bar ch-commit history-head">
        <span className="ch-sha" title={commit.sha}>
          {commit.short}
        </span>
        <span className="ch-subject">{commit.subject}</span>
        <span className="spacer" />
        {commit.cards.map(id => (
          <CardChip key={id} board={board} id={id} />
        ))}
        <span>
          {commit.author} · {localTime(commit.date)}
          {commit.parents > 1 ? ' · merge, against its first parent' : ''}
        </span>
        {files.list && (
          <span className="ch-sum">
            {files.list.length} file{files.list.length === 1 ? '' : 's'} · <span className="add">+{sum.add}</span> <span className="del">−{sum.del}</span>
          </span>
        )}
      </div>
      {commit.body && <pre className="history-message">{commit.body}</pre>}
      {files.error ? (
        <div className="ch-empty">{files.error}</div>
      ) : !files.list ? (
        <div className="ch-empty">Reading the commit…</div>
      ) : file ? (
        <div className="ch-body">
          <nav className="ch-files" aria-label="Files">
            {files.list.map(f => (
              <FileRow key={f.path} file={f} on={f === file} onPick={() => setChosen(f.path)} />
            ))}
          </nav>
          <Diff owner={owner} dir={dir} scope={commit.sha} file={file} read={() => api.git.commitTexts(board, repo, commit.sha, file.path, file.from)} />
        </div>
      ) : (
        <div className="ch-empty">This commit changes no file.</div>
      )}
    </div>
  )
}

/** A card a commit names: a click shows it, on whichever board of the project it is found. */
function CardChip({ board, id }: { board: string; id: string }) {
  const project = projectIdOf(board)
  const at = useStore(s => Object.values(s.boards).find(b => projectIdOf(b.path) === project && b.cards.some(c => c.id === id))?.path)
  return (
    <button className="ghost small history-card" title={at ? `Show ${id}` : `${id}: not on an open board`} disabled={!at} onClick={() => at && void actions.showCard(at, id)}>
      {id}
    </button>
  )
}

/** A commit's date as the list shows it: the time today, the day this year, else the date. */
function shortDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const now = new Date()
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString([], { timeStyle: 'short' })
  if (date.getFullYear() === now.getFullYear()) return date.toLocaleDateString([], { month: 'short', day: 'numeric' })
  return date.toLocaleDateString([], { dateStyle: 'medium' })
}
