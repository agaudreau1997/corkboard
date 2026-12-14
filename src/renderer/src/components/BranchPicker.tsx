// The status bar's branch picker: a click on a repo box's branch opens it over the window, in the
// look of Ctrl+P. It lists the branches the repo's main checkout can switch to (its own, the one
// checked out first, then the newest; then the remotes' it has no branch for yet), filtered as
// you type, and offers to make a new branch at HEAD under the name typed. Enter switches
// (actions.switchBranch, `git switch`, which keeps uncommitted changes that don't clash and
// refuses when some would be lost). A branch checked out in another worktree (a session's) can't
// be checked out twice, and says where it is. Its foot leads to the History page of the branch
// (in the main window, which has the Files tab; a project's own window switches only).

import { useEffect, useMemo, useRef, useState } from 'react'
import { type Branch, branchNameProblem, type SwitchHow } from '@shared/history'
import { actions, api, errorText, localTime, PROJECT, projectIdOf, useStore } from '../state'
import { Icon } from './Icon'

/** The picker, while it is open. */
export function BranchPicker() {
  const picker = useStore(s => s.branchPicker)
  return picker ? <Picker key={`${picker.path}\0${picker.repo}`} path={picker.path} repo={picker.repo} /> : null
}

type Option = { kind: 'branch'; branch: Branch } | { kind: 'create'; name: string; problem?: string }

function Picker({ path, repo }: { path: string; repo: string }) {
  const [branches, setBranches] = useState<{ list: Branch[]; error?: string }>()
  const [query, setQuery] = useState('')
  const [at, setAt] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const several = useStore(s => (s.repo?.path === path ? s.repo.statuses.length > 1 : false))

  useEffect(() => {
    let live = true
    api.git.branches(path, repo).then(
      list => live && setBranches({ list }),
      error => live && setBranches({ list: [], error: errorText(error) }),
    )
    return () => {
      live = false
    }
  }, [path, repo])

  const current = branches?.list.find(b => b.current)
  const typed = query.trim()
  const options = useMemo<Option[]>(() => {
    // Nothing until the branches are read: else a name typed quickly, and Enter, would make a
    // branch where one by that name (or close to it) was there to switch to.
    if (!branches) return []
    const all = branches.list
    const q = typed.toLowerCase()
    const found: Option[] = all.filter(b => b.name.toLowerCase().includes(q)).map(branch => ({ kind: 'branch', branch }))
    if (!typed || all.some(b => !b.remote && b.name === typed)) return found
    const create: Option = { kind: 'create', name: typed, problem: branchNameProblem(typed, all.filter(b => !b.remote).map(b => b.name)) }
    // No branch by that name: making one is what Enter does, unless the name is close to one.
    return found.length ? [...found, create] : [create]
  }, [branches, typed])
  const index = Math.min(at, options.length - 1)
  const chosen = options[index]

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [at, query])

  const close = () => useStore.setState({ branchPicker: null })
  const usable = (o: Option | undefined) => !!o && (o.kind === 'create' ? !o.problem : !o.branch.worktree)
  const pick = (o: Option | undefined) => {
    if (!o || !usable(o)) return
    close()
    if (o.kind === 'branch' && o.branch.current) return
    const [name, how]: [string, SwitchHow] = o.kind === 'create' ? [o.name, 'create'] : [o.branch.name, o.branch.remote ? 'remote' : 'local']
    void actions.switchBranch(path, repo, name, how)
  }
  const history = () => {
    close()
    actions.showHistory(projectIdOf(path), repo)
  }

  return (
    <div className="search-scrim" onMouseDown={e => e.target === e.currentTarget && close()}>
      <div className="search-palette branch-picker" role="dialog" aria-label={`Switch the branch of ${repo}`}>
        <div className="search-input">
          <Icon name="search" />
          <input
            autoFocus
            role="combobox"
            aria-expanded
            aria-controls="branch-results"
            aria-activedescendant={chosen ? `branch-${index}` : undefined}
            aria-label="Branch name"
            placeholder={`Switch ${several ? `${repo} ` : ''}to a branch, or type a new one's name`}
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
                setAt(i => (options.length ? (Math.min(i, options.length - 1) + step + options.length) % options.length : 0))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                pick(chosen)
              } else if (e.key === 'Escape') {
                close()
              } else return
              e.stopPropagation()
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="search-results" id="branch-results" role="listbox" aria-label="Branches" ref={list}>
          {options.map((o, i) => {
            const selected = i === index
            const disabled = !usable(o)
            return (
              <div
                key={o.kind === 'create' ? '\0create' : `${o.branch.remote ? 'r' : 'l'}:${o.branch.name}`}
                id={`branch-${i}`}
                role="option"
                aria-selected={selected}
                aria-disabled={disabled || undefined}
                className={`search-result${selected ? ' selected' : ''}${disabled ? ' disabled' : ''}`}
                onMouseMove={() => !selected && setAt(i)}
                onClick={() => pick(o)}
              >
                <span className="search-icon">{o.kind === 'create' ? <Icon name="plus" /> : <Icon name="branch" />}</span>
                {o.kind === 'create' ? (
                  <>
                    <span className="search-label">
                      Make <b>{o.name}</b>
                      {current ? ` from ${current.name}` : ' at HEAD'}, and switch to it
                    </span>
                    {o.problem && <span className="search-where">{o.problem}</span>}
                  </>
                ) : (
                  <>
                    <span className="search-label">{o.branch.name}</span>
                    <span className="search-where" title={localTime(o.branch.date)}>
                      {o.branch.current
                        ? 'checked out'
                        : o.branch.worktree
                          ? `checked out in ${o.branch.worktree}`
                          : o.branch.remote
                            ? 'remote: makes a branch that tracks it'
                            : (o.branch.upstream ?? '')}
                    </span>
                  </>
                )}
              </div>
            )
          })}
          {!branches ? (
            <p className="search-none">Reading the branches…</p>
          ) : branches.error ? (
            <p className="search-none">{branches.error}</p>
          ) : (
            !options.length && <p className="search-none">No branch.</p>
          )}
        </div>
        <div className="search-foot">
          <span>↑↓ to move</span>
          <span>Enter to switch</span>
          <span className="spacer" />
          {/* A project's own window has no Files tab: its History is in the main window's. */}
          {!PROJECT && (
            <button className="ghost small" onClick={history}>
              History of {current?.name ?? 'HEAD'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
