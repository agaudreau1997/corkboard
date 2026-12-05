// The code repo panel: a small strip floating at the bottom right of the board, for the code repos
// of the board in this tab (boards can name different ones, so it follows the tab, not the
// project). For each, it says the branch, how far it is ahead of and behind its upstream, and how
// many files are changed and not committed, and pushes and pulls; the main process watches the
// repos, so a commit made in a terminal shows here at once. It stays out of the way: one line per
// repo, and nothing at all for a board with no code repo on this machine. A line is two rows: the
// counts over what is changed on the left, Pull and Push (an arrow over a word, so they read at a
// glance) over the branch on the right. With several repos, each line opens with the repo's name,
// level with the branch.
// A repo with a run command (the board's for the main one, its own for another) gets Run on its
// line: it starts the command in that repo, in a terminal tab of its own, and while that runs the
// button is Stop, with Restart beside it. Each repo's run is its own, so a game and its engine, or
// a backend and a frontend, run side by side.

import { useEffect } from 'react'
import type { BoardRun, CodeRepo, RepoStatus } from '@shared/types'
import { actions, runKey, sameRun, useStore } from '../state'
import { Icon } from './Icon'

export function RepoPanel({ path, repos }: { path: string; repos: CodeRepo[] | undefined }) {
  const repo = useStore(s => (s.repo?.path === path ? s.repo : null))
  // Watched again when the board's repos change (a path set in its settings).
  const watched = JSON.stringify(repos?.map(r => [r.name, r.path]) ?? [])

  useEffect(() => {
    void actions.watchRepo(path)
    return () => void actions.watchRepo(null)
  }, [path, watched])

  if (!repo?.statuses.length) return null
  const several = repo.statuses.length > 1
  return (
    <div className="repo-panel" role="group" aria-label={several ? 'Code repos' : 'Code repo'}>
      {repo.statuses.map(status => {
        const def = repos?.find(r => r.name === status.name)
        return (
          <RepoLine
            key={status.name}
            path={path}
            status={status}
            about={several ? def?.about : undefined}
            named={several}
            busy={repo.busy?.repo === status.name ? repo.busy.op : undefined}
            locked={!!repo.busy}
            run={def?.run}
          />
        )
      })}
    </div>
  )
}

function RepoLine({
  path,
  status,
  about,
  named,
  busy,
  locked,
  run,
}: {
  path: string
  status: RepoStatus
  about?: string
  named: boolean
  busy?: 'push' | 'pull'
  /** A push or pull is under way in one of the repos: the buttons wait for it. */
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

  let pushTitle = upstream ? `Push ${branch} to ${upstream}` : `Push ${branch} to ${status.remote} and set its upstream`
  if (!branch) pushTitle = 'HEAD is detached: there is no branch to push'
  else if (!status.remote) pushTitle = 'The repo has no remote'
  else if (upstream && !ahead) pushTitle = 'Nothing to push'
  let pullTitle = `Pull ${upstream}, fast-forward only`
  if (!upstream) pullTitle = branch ? `${branch} has no upstream to pull from` : 'HEAD is detached'
  else if (diverged) pullTitle = `${branch} and ${upstream} have diverged: merge or rebase it yourself`

  return (
    <div className="repo-row" role="group" aria-label={named ? status.name : undefined} title={status.repo}>
      {named && (
        <span className="repo-name" title={about ? `${status.repo}: ${about}` : status.repo}>
          {status.name}
        </span>
      )}
      <div className="repo-state">
        {upstream ? (
          <span className={`repo-counts${diverged ? ' diverged' : ''}`} title={`Against ${upstream}, as of the last fetch`}>
            <span className="repo-ahead" title={`${ahead} commit${ahead === 1 ? '' : 's'} to push`}>
              ↑{ahead}
            </span>
            <span className="repo-behind" title={`${behind} commit${behind === 1 ? '' : 's'} to pull`}>
              ↓{behind}
            </span>
            {diverged && <span>diverged</span>}
          </span>
        ) : (
          branch && <span className="repo-note">{status.remote ? 'no upstream' : 'no remote'}</span>
        )}
        {changed > 0 && (
          <span className="repo-changed" title={`${changed} file${changed === 1 ? '' : 's'} changed and not committed`}>
            {changed} changed
          </span>
        )}
      </div>
      <div className="repo-actions">
        <div className="repo-buttons">
          {run?.command.trim() &&
            (running ? (
              <>
                <button className="ghost" title={`Stop ${run.command}`} disabled={stopping} onClick={() => void actions.stopProject(path, name)}>
                  <Icon name="stop" />
                  {stopping ? 'Stopping…' : 'Stop'}
                </button>
                <button
                  className="ghost"
                  title={`Stop ${run.command} and start it again`}
                  disabled={stopping}
                  onClick={() => void actions.stopProject(path, name, true)}
                >
                  <Icon name="refresh" />
                  Restart
                </button>
              </>
            ) : (
              <button className="ghost" title={`Run ${run.command}, in a terminal tab`} onClick={() => void actions.runProject(path, name)}>
                <Icon name="play" />
                Run
              </button>
            ))}
          <button
            className="ghost"
            title={pullTitle}
            disabled={locked || !upstream || diverged}
            onClick={() => void actions.pullRepo(path, status.name)}
          >
            <Icon name="arrow-down" />
            {busy === 'pull' ? 'Pulling…' : 'Pull'}
          </button>
          <button
            className="ghost"
            title={pushTitle}
            disabled={locked || !branch || !status.remote || (!!upstream && !ahead)}
            onClick={() => void actions.pushRepo(path, status.name)}
          >
            <Icon name="arrow-up" />
            {busy === 'push' ? 'Pushing…' : 'Push'}
          </button>
        </div>
        <span className="repo-branch">{branch ?? `detached at ${status.head ?? '?'}`}</span>
      </div>
    </div>
  )
}
