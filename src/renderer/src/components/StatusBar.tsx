// The status bar along the bottom of a project's main area, under its board and under a session of
// it alike, so the repos stay in sight while an agent works in them. It follows the tab that is
// lit: that project tab's board, or the session in front's own board (boards can name different
// code repos), and holds:
//
// - one box per code repo of that board, each with a colour edge taken from its name, its name,
//   branch, how far it is ahead of (↑) and behind (↓) its upstream, and how many files are changed
//   (or *clean*). The branch is a button: it opens the branch picker (BranchPicker.tsx), which
//   switches the checkout and leads to its History page. The main process watches the repos, so a
//   commit made in a terminal shows at once. A repo slow to answer (a big tree, read for the first
//   time) gets its box once it has, and the others don't wait for it. Push, Pull and Run sit joined
//   at the box's end, so it is plain which repo they act on; Run is Stop and Restart while that repo's run goes, and each repo's run is
//   its own, so a game and its engine run side by side. Push asks first; Pull only fast-forwards.
//   A right-click anywhere on the box opens a terminal in that repo.
// - the board repo's sync, only while it runs (once it has run a while) or once it stopped
//   (useSyncNotice): syncing it is the app's job, so while all is well it says nothing. Stopped,
//   it says what happened, with *Look* (a shell in the board repo, where `git status` tells the
//   rest) and *Retry*. Offline is nothing to act on here: a muted word, with nothing to click.
//
// With no code repo on this machine and nothing to say about the sync, there is no bar at all.

import { type CSSProperties, useEffect } from 'react'
import { repoHue } from '@shared/syncstate'
import type { BoardRun, CodeRepo, RepoStatus } from '@shared/types'
import { actions, projectIdOf, runKey, sameRun, sessionInFront, useStore } from '../state'
import { filesBoardOf } from '../files'
import { useSyncNotice } from '../syncnotice'
import { openContextMenu } from './ContextMenu'
import { Icon } from './Icon'

export function StatusBar() {
  // The board in front: the lit project tab's (or the Files tab's board), or the session in front's
  // own. A session of no project has none.
  const path = useStore(s => {
    if (s.mode === 'boards') return s.activeTab
    if (s.mode === 'files') return (s.activeFiles && filesBoardOf(s, s.activeFiles)) || null
    const front = sessionInFront(s)
    return (front && s.terminals.find(t => t.id === front)?.boardKey) || null
  })
  return path ? <ProjectStatus key={path} path={path} /> : null
}

function ProjectStatus({ path }: { path: string }) {
  const repos = useStore(s => s.boards[path]?.repos)
  const loaded = useStore(s => !!s.boards[path])
  const statuses = useStore(s => (s.repo?.path === path ? s.repo.statuses : undefined))
  const busy = useStore(s => (s.repo?.path === path ? s.repo.busy : undefined))
  const project = useStore(s => s.projects.find(p => p.id === projectIdOf(path)))
  const notice = useSyncNotice(project?.sync)
  // Watched again when the board's repos change (a path set in its settings, a repo added).
  const watched = JSON.stringify(repos?.map(r => [r.name, r.path]) ?? [])

  useEffect(() => {
    // A session's board may not have been opened yet: its run commands are on it.
    if (!loaded) void actions.loadBoard(path).catch(() => {})
  }, [path, loaded])

  // The watch doesn't end between one set of repos and the next: the bar keeps its boxes until
  // the new ones answer, and a big repo read for the first time takes its time.
  useEffect(() => {
    void actions.watchRepo(path)
  }, [path, watched])
  // The watch ends with the bar: another board in front, or none.
  useEffect(() => () => void actions.watchRepo(null), [path])

  if (!statuses?.length && !notice) return null
  return (
    <footer className="status-bar" aria-label="Status">
      {statuses?.map(status => {
        const def = repos?.find(r => r.name === status.name)
        return (
          <RepoBox
            key={status.name}
            path={path}
            status={status}
            def={def}
            several={statuses.length > 1}
            busy={busy?.repo === status.name ? busy.op : undefined}
            locked={!!busy}
            run={def?.run}
          />
        )
      })}
      {notice && project && (
        <div className={`sync-chip ${notice.kind}`} role="status" title={project.sync.message ?? notice.text}>
          {notice.kind === 'syncing' && <span className="spinner" aria-hidden="true" />}
          {notice.kind === 'stopped' && <span aria-hidden="true">⚠</span>}
          <span className="sync-text">{notice.text}</span>
          {notice.kind === 'stopped' && (
            <span className="sync-actions">
              <button
                className="small"
                title="Open a shell in the board repo, where git status says the rest"
                onClick={() => void actions.lookAtSync(project.id)}
              >
                Look
              </button>
              <button className="small" title="Sync the board repo again" onClick={() => void actions.syncNow(project.id)}>
                Retry
              </button>
            </span>
          )}
        </div>
      )}
    </footer>
  )
}

function RepoBox({
  path,
  status,
  def,
  several,
  busy,
  locked,
  run,
}: {
  path: string
  status: RepoStatus
  def?: CodeRepo
  several: boolean
  busy?: 'push' | 'pull' | 'switch'
  /** A push, pull or switch is under way in one of the repos: the buttons wait for it. */
  locked: boolean
  /** The repo's run command: it runs in that repo's checkout. */
  run?: BoardRun
}) {
  // The repo's run, while its terminal is still going.
  const name = status.name
  const running = useStore(s => s.terminals.some(t => sameRun(t, path, name) && s.exited[t.id] === undefined))
  const stopping = useStore(s => s.runStopping.includes(runKey(path, name)))
  const { branch, upstream, ahead, behind, changed } = status
  const diverged = !!upstream && ahead > 0 && behind > 0
  // Several repos: a question or a title names the one it is about.
  const where = several ? ` (${name})` : ''

  let pushTitle = upstream ? `Push ${branch} to ${upstream}` : `Push ${branch} to ${status.remote} and set its upstream`
  if (!branch) pushTitle = 'HEAD is detached: there is no branch to push'
  else if (!status.remote) pushTitle = 'The repo has no remote'
  else if (upstream && !ahead) pushTitle = 'Nothing to push'
  let pullTitle = `Pull ${upstream}, fast-forward only`
  if (!upstream) pullTitle = branch ? `${branch} has no upstream to pull from` : 'HEAD is detached'
  else if (diverged) pullTitle = `${branch} and ${upstream} have diverged: merge or rebase it yourself`

  return (
    <div
      className="repo-box"
      role="group"
      aria-label={name}
      style={{ '--repo-hue': repoHue(name) } as CSSProperties}
      title={def?.about ? `${status.repo}: ${def.about}` : status.repo}
      onContextMenu={e =>
        // Above the pointer: the bar is at the foot of the window.
        openContextMenu(
          e,
          [
            {
              label: 'Open terminal here',
              hint: name,
              onSelect: () => void actions.repoTerminal(path, status.repo, several ? `shell · ${name}` : 'shell'),
            },
          ],
          { above: true },
        )
      }
    >
      <span className="repo-name">{name}</span>
      <button
        className="repo-branch"
        title={`${branch ? `On ${branch}` : 'HEAD is detached'}: switch the branch, or see its history${where}`}
        aria-haspopup="dialog"
        disabled={locked}
        onClick={() => actions.openBranchPicker(path, name)}
      >
        {busy === 'switch' ? 'Switching…' : (branch ?? `detached at ${status.head ?? '?'}`)}
      </button>
      <span className={`repo-state${diverged ? ' diverged' : ''}`}>
        {upstream ? (
          <>
            {ahead > 0 && (
              <span className="repo-ahead" title={`${ahead} commit${ahead === 1 ? '' : 's'} to push to ${upstream}, as of the last fetch`}>
                ↑{ahead}
              </span>
            )}
            {behind > 0 && (
              <span className="repo-behind" title={`${behind} commit${behind === 1 ? '' : 's'} to pull from ${upstream}, as of the last fetch`}>
                ↓{behind}
              </span>
            )}
            {diverged && <span>diverged</span>}
          </>
        ) : (
          branch && <span className="repo-note">{status.remote ? 'no upstream' : 'no remote'}</span>
        )}
        {changed > 0 ? (
          <span className="repo-changed" title={`${changed} file${changed === 1 ? '' : 's'} changed and not committed`}>
            {changed} changed
          </span>
        ) : (
          <span className="repo-clean" title="No file changed since the last commit">
            clean
          </span>
        )}
      </span>
      <span className="repo-actions">
        <button
          title={pushTitle + where}
          disabled={locked || !branch || !status.remote || (!!upstream && !ahead)}
          onClick={() => void actions.pushRepo(path, name)}
        >
          <Icon name="arrow-up" />
          {busy === 'push' ? 'Pushing…' : 'Push'}
        </button>
        <button title={pullTitle + where} disabled={locked || !upstream || diverged} onClick={() => void actions.pullRepo(path, name)}>
          <Icon name="arrow-down" />
          {busy === 'pull' ? 'Pulling…' : 'Pull'}
        </button>
        {run?.command.trim() &&
          (running ? (
            <>
              <button className="stop" title={`Stop ${run.command}`} disabled={stopping} onClick={() => void actions.stopProject(path, name)}>
                <Icon name="stop" />
                {stopping ? 'Stopping…' : 'Stop'}
              </button>
              <button title={`Stop ${run.command} and start it again`} disabled={stopping} onClick={() => void actions.stopProject(path, name, true)}>
                <Icon name="refresh" />
                Restart
              </button>
            </>
          ) : (
            <button className="run" title={`Run ${run.command}, in a session of its own`} onClick={() => void actions.runProject(path, name)}>
              <Icon name="play" />
              Run
            </button>
          ))}
      </span>
    </div>
  )
}
