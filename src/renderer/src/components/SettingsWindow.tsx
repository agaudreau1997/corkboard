// The settings: one window for the three scopes a setting can belong to. Corkboard's own (this
// machine's app config: General, Agents, Notifications), the project's (its board repo and this
// machine's entry for it: General, Colours, Agent, Work mode, and its Archive) and the board's (its board.json and
// this machine's paths: General, Code repos, Run, Lists, Flow and prompts). The nav on the left
// lists the sections; every entry point (the gear, the board header's Project and Board buttons,
// the menus' Settings…) opens the window on its own section.
//
// Each scope keeps a draft of its settings while the window is open, so a move between sections
// loses nothing, and Save writes the scopes that were touched, the way the three dialogs this
// replaces each wrote theirs: a board title typed letter by letter is one commit, not one a key.
// Every row says where it is kept, this machine or the board repo, since that decides whether the
// other machines see it.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { describeAccount } from '@shared/account'
import { agentCapabilities, AGENTS, agentOf, instructionsFiles, type AgentDefinition } from '@shared/agents'
import { AGENTS_GUIDE_FILE, BOARD_GUIDE_FILE } from '@shared/boardguide'
import { savedLists, setListComplete } from '@shared/boardmeta'
import { freezeListColors, listCompletes } from '@shared/cardfile'
import type { IconName } from '@shared/icons'
import { isTicketUrl } from '@shared/project'
import { localRepoKey, repoDefs, repoMeta, rowName, savedRun } from '@shared/repos'
import { isEmptyTheme } from '@shared/theme'
import type {
  BoardMeta,
  BoardRun,
  ClaudeAccounts,
  CodeRepoFrom,
  DiscussIn,
  ListDef,
  LoadedBoard,
  ProjectNode,
  ProjectSettingsPatch,
  ProjectTheme,
} from '@shared/types'
import { moveWithinItems } from '../boardmenu'
import { actions, api, findNode, flatten, useStore, type SettingsSection } from '../state'
import { openMenuFrom } from './ContextMenu'
import { Icon } from './Icon'
import { ArchiveSection } from './ArchiveSection'
import { iconFromFile, ProjectMark } from './ProjectMark'
import { SuggestTheme } from './SuggestTheme'
import { ThemeColors, ThemeTiles } from './ThemeEditor'

/* ---- the pieces every section is made of ------------------------------------------------- */

/** Where a setting is kept: this machine's app config, or the board repo every machine shares. */
type Kept = 'machine' | 'repo'

function Where({ kept }: { kept: Kept }) {
  return kept === 'machine' ? (
    <small className="where machine" title="Kept in this app's settings on this computer, never synced">
      this machine
    </small>
  ) : (
    <small className="where repo" title="Kept in the board repo: every machine sees it">
      board repo
    </small>
  )
}

/** A setting: its name, where it is kept and a line of help on the left, its control on the right. */
function Row({
  name,
  help,
  kept,
  wide,
  children,
}: {
  name: ReactNode
  help?: ReactNode
  kept?: Kept
  /** The control goes under the name, across the row: a text area, a table. */
  wide?: boolean
  children?: ReactNode
}) {
  return (
    <div className={`sr${wide ? ' wide' : ''}`}>
      <div className="sr-l">
        <b>
          {name}
          {kept && <Where kept={kept} />}
        </b>
        {help && <span className="sr-h">{help}</span>}
      </div>
      {children !== undefined && <div className="sr-c">{children}</div>}
    </div>
  )
}

/** Rows that go together, in one quiet box, under a heading or none. */
function Group({ title, label, children }: { title?: ReactNode; label?: string; children: ReactNode }) {
  return (
    <section className="sg-wrap" role={label ? 'group' : undefined} aria-label={label}>
      {title && <h3 className="sg-t">{title}</h3>}
      <div className="sg">{children}</div>
    </section>
  )
}

/** An on/off setting: a checkbox drawn as a switch, named for the tests and the screen readers. */
function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
  return <input type="checkbox" className="switch" aria-label={label} checked={checked} onChange={e => onChange(e.target.checked)} />
}

/* ---- the drafts ---------------------------------------------------------------------------- */

/** Corkboard's own settings, from this machine's app config. */
function useAppDraft() {
  const [saved] = useState(() => {
    const config = useStore.getState().config
    return {
      discussIn: (config?.discussIn ?? 'terminal') as DiscussIn,
      agent: config?.defaultAgent ?? 'claude',
      workDir: config?.workClaudeDir ?? '',
      desktop: config?.notify?.desktop !== false,
      permission: !!config?.notify?.permission,
      command: config?.notify?.command ?? '',
    }
  })
  const [draft, setDraft] = useState(saved)
  const [touched, setTouched] = useState(false)
  const set = (patch: Partial<typeof saved>) => {
    setDraft(d => ({ ...d, ...patch }))
    setTouched(true)
  }
  const save = async () => {
    if (!touched) return
    await actions.setNotify({ desktop: draft.desktop, command: draft.command, permission: draft.permission })
    if (draft.discussIn !== saved.discussIn) await actions.setDiscussIn(draft.discussIn)
    if (draft.agent !== saved.agent) await actions.setDefaultAgent(draft.agent === 'claude' ? null : draft.agent)
    if (draft.workDir.trim() !== saved.workDir) await actions.setWorkClaudeDir(draft.workDir)
  }
  return { draft, set, save, saved }
}

type AppDraft = ReturnType<typeof useAppDraft>

/** A project's settings: project.json and theme.json in its board repo, and this machine's entry. */
function useProjectDraft(id: string | undefined) {
  const project = useStore(s => s.projects.find(p => p.id === id))
  const [saved] = useState(() => ({ agent: (id && useStore.getState().config?.projectAgents?.[id]) || '' }))
  const [draft, setDraft] = useState(() => ({
    name: project?.name ?? '',
    codeRepo: project?.codeRepo ?? '',
    theme: project?.theme ?? null,
    work: !!project?.work,
    ticketUrl: project?.ticketUrl ?? '',
    icon: project?.icon,
    mainBoard: project?.mainBoard,
    agent: saved.agent,
  }))
  const [touched, setTouched] = useState(false)
  const [themeEdited, setThemeEdited] = useState(false)
  const set = (patch: Partial<typeof draft>) => {
    setDraft(d => ({ ...d, ...patch }))
    setTouched(true)
    if ('theme' in patch) setThemeEdited(true)
  }
  /** What a suggestion wrote already: shown as the draft's, with nothing left to save for it. */
  const took = (theme: ProjectTheme, icon: string | undefined) => setDraft(d => ({ ...d, theme, icon: icon ?? d.icon }))
  const save = async () => {
    if (!project || !id || (!touched && !themeEdited)) return
    if (themeEdited) await api.projects.setTheme(id, isEmptyTheme(draft.theme) ? null : draft.theme)
    const patch: ProjectSettingsPatch = {
      ...(draft.work !== !!project.work ? { work: draft.work } : {}),
      ...((draft.ticketUrl.trim() || undefined) !== project.ticketUrl ? { ticketUrl: draft.ticketUrl.trim() || null } : {}),
      ...(draft.icon !== project.icon ? { icon: draft.icon ?? null } : {}),
      ...(draft.mainBoard && draft.mainBoard !== project.mainBoard
        ? { board: draft.mainBoard.slice(draft.mainBoard.indexOf(':') + 1) }
        : {}),
    }
    if (Object.keys(patch).length) await api.projects.setSettings(id, patch)
    await api.projects.update(id, { name: draft.name, codeRepo: draft.codeRepo.trim() || null })
    if (draft.agent !== saved.agent) await actions.setProjectAgent(id, draft.agent || null)
    await actions.refreshTree()
    for (const key of Object.keys(useStore.getState().boards)) if (key.startsWith(`${id}:`)) await actions.loadBoard(key)
  }
  return { project, draft, set, took, save, saved, themeEdited }
}

type ProjectDraft = ReturnType<typeof useProjectDraft>

/** A board's run as the window edits it, from what board.json holds, which may be hand-written. */
function runObject(run: unknown): BoardRun {
  const kept = run && typeof run === 'object' ? (run as Record<string, unknown>) : {}
  return { ...kept, command: typeof kept.command === 'string' ? kept.command : '', close: kept.close === true || undefined }
}

/**
 * A code repo as the board settings edit it: its board.json fields and this machine's path, and
 * its run command (the board's `run` for the main one) as edited and as board.json held it.
 */
type RepoRow = { name: string; path: string; about: string; local: string; run?: unknown; runWas?: unknown }

/** The rows of a board's own repos (one empty row when it names none, and inherits or has none). */
function repoRowsOf(board: LoadedBoard, local: Record<string, string>): RepoRow[] {
  const defs = repoDefs(board.meta)
  if (defs) {
    return defs.map((d, i) => ({
      name: d.name,
      path: d.path ?? '',
      about: d.about ?? '',
      local: local[localRepoKey(board.path, d.name, false)] ?? (i === 0 ? (local[board.path] ?? '') : ''),
      run: i === 0 ? board.meta.run : d.run,
      runWas: i === 0 ? board.meta.run : d.run,
    }))
  }
  return [{ name: '', path: board.meta.codeRepo ?? '', about: '', local: local[board.path] ?? '', run: board.meta.run, runWas: board.meta.run }]
}

/** A board's settings: its board.json, and this machine's paths to its code repos. */
function useBoardDraft(path: string | undefined) {
  const board = useStore(s => (path ? s.boards[path] : undefined))
  const savedLocal = useStore(s => s.config?.codeRepos)
  const [meta, setMetaRaw] = useState<BoardMeta | undefined>(board?.meta)
  const [rows, setRowsRaw] = useState<RepoRow[]>(() => (board ? repoRowsOf(board, savedLocal ?? {}) : []))
  const [runInherited] = useState(board?.run && !board.meta.run ? board.run.command : undefined)
  const [touched, setTouched] = useState(false)
  const setMeta = (next: BoardMeta) => {
    setMetaRaw(next)
    setTouched(true)
  }
  const setRows = (next: RepoRow[]) => {
    setRowsRaw(next)
    setTouched(true)
  }
  const save = async () => {
    if (!board || !meta || !path || !touched) return
    // Each list keeps every key but the ones this window edits: a colour or a sort it never shows
    // is not a colour or a sort to drop. A list added here is named from its title as saved.
    const lists = savedLists(meta.lists, board.meta.lists)
    // The main repo's run is the board's; the others' go on their entries.
    const repos = repoMeta(rows.map((row, i) => ({ ...row, run: i ? savedRun(row.run, row.runWas) : undefined })))
    const names = (repos.repos ?? []).map(r => r.name)
    const twice = names.find((n, i) => names.indexOf(n) !== i)
    if (twice) throw new Error(`Two code repos are named ${twice}: each needs a name of its own.`)
    // This machine's paths: the main repo's under the board's key, the others' beside it; those of
    // a repo removed or renamed go.
    const local: Record<string, string> = {}
    rows.forEach((row, i) => {
      const name = rowName(row)
      if (row.local.trim() && (name || i === 0)) local[localRepoKey(path, name, i === 0)] = row.local.trim()
    })
    const saved = Object.entries(savedLocal ?? {}).filter(([k]) => k === path || k.startsWith(`${path}#`))
    const changed = [
      ...saved.filter(([k]) => !(k in local)).map(([k]) => [k, null] as const),
      ...Object.entries(local).filter(([k, v]) => savedLocal?.[k] !== v),
    ]
    for (const [k, v] of changed) await api.config.setCodeRepo(k, v)
    if (changed.length) useStore.setState({ config: await api.config.get() })
    await api.boards.updateMeta(path, {
      title: meta.title,
      lists,
      ...repos,
      flow: meta.flow?.doing || meta.flow?.done ? meta.flow : undefined,
      promptNotes: meta.promptNotes || undefined,
      run: rows.length ? savedRun(rows[0].run, rows[0].runWas) : board.meta.run,
    })
    await actions.loadBoard(path)
    await actions.refreshTree()
  }
  return { board, meta, setMeta, rows, setRows, runInherited, save }
}

type BoardDraft = ReturnType<typeof useBoardDraft>

/**
 * Who the usual account and the work folder are signed in as, asked of Claude Code when a section
 * that names them opens (`claude auth status`, a fraction of a second each); `check` asks again.
 */
function useAccounts(enabled = true): { accounts: ClaudeAccounts | null; check: () => Promise<void>; checking: boolean } {
  const [accounts, setAccounts] = useState<ClaudeAccounts | null>(null)
  const [checking, setChecking] = useState(false)
  const check = async () => {
    setChecking(true)
    try {
      setAccounts(await api.claude.accounts())
    } catch (error) {
      actions.toast((error as Error).message, 'error')
    } finally {
      setChecking(false)
    }
  }
  useEffect(() => {
    if (enabled) void check()
  }, [enabled])
  return { accounts, check, checking }
}

/** The variables that outrank every folder's login, when the app was started with one. */
function OverridesWarning({ names }: { names: string[] }) {
  if (!names.length) return null
  return (
    <small className="danger account-overrides">
      Corkboard was started with {names.join(', ')} set, which Claude Code uses ahead of any folder's login: every
      project, work or not, runs under that one. Unset it where Corkboard is started from to keep the accounts apart.
    </small>
  )
}

/* ---- the window ---------------------------------------------------------------------------- */

/** A section in the nav: its name, and the icon before it. */
export type NavItem = { section: SettingsSection; label: string; icon: IconName }

export const APP_NAV: NavItem[] = [
  { section: 'general', label: 'General', icon: 'gear' },
  { section: 'agents', label: 'Agents', icon: 'prompt' },
  { section: 'notifications', label: 'Notifications', icon: 'bell' },
]
export const PROJECT_NAV: NavItem[] = [
  { section: 'project', label: 'General', icon: 'briefcase' },
  { section: 'colours', label: 'Colours', icon: 'palette' },
  { section: 'agent', label: 'Agent', icon: 'prompt' },
  { section: 'work', label: 'Work mode', icon: 'briefcase' },
  { section: 'archive', label: 'Archive', icon: 'archive' },
]
export const BOARD_NAV: NavItem[] = [
  { section: 'board', label: 'General', icon: 'board' },
  { section: 'repos', label: 'Code repos', icon: 'branch' },
  { section: 'run', label: 'Run', icon: 'play' },
  { section: 'lists', label: 'Lists', icon: 'lists' },
  { section: 'flow', label: 'Flow and prompts', icon: 'arrow-right' },
]

export function SettingsWindow({ section: opened, project: projectId, board: boardPath }: { section: SettingsSection; project?: string; board?: string }) {
  const app = useAppDraft()
  const project = useProjectDraft(projectId)
  const board = useBoardDraft(boardPath)
  const hasProject = !!project.project
  const hasBoard = !!board.board && !!board.meta
  // A section of a scope that isn't there (a project gone meanwhile) falls back to Corkboard's own.
  const usable = (s: SettingsSection) =>
    APP_NAV.some(n => n.section === s) ||
    (hasProject && PROJECT_NAV.some(n => n.section === s)) ||
    (hasBoard && BOARD_NAV.some(n => n.section === s))
  const [chosen, setSection] = useState<SettingsSection>(opened)
  const section = usable(chosen) ? chosen : 'general'
  const [suggesting, setSuggesting] = useState(false)
  const [busy, setBusy] = useState(false)

  // The window wears the theme as it is edited, and its own again once the settings close. A
  // suggestion on screen shows its own theme instead, and this puts the edited one back after it.
  useEffect(() => {
    if (projectId && project.themeEdited && !suggesting) useStore.setState({ themePreview: { projectId, theme: project.draft.theme } })
  }, [projectId, project.draft.theme, project.themeEdited, suggesting])
  useEffect(() => () => useStore.setState({ themePreview: null }), [])
  // The agents found on this machine, asked again as the window opens: one installed meanwhile shows.
  useEffect(() => {
    void actions.refreshAgents(true)
  }, [])

  /** Saves every scope touched; false (and a toast) when one fails, the window staying open. */
  const saveAll = async (): Promise<boolean> => {
    setBusy(true)
    try {
      await app.save()
      await project.save()
      await board.save()
      actions.setModal(null)
      return true
    } catch (error) {
      actions.toast((error as Error).message, 'error')
      return false
    } finally {
      setBusy(false)
    }
  }

  const nav = (title: ReactNode, items: NavItem[]) => (
    <>
      <div className="set-grp">{title}</div>
      {items.map(item => (
        <button
          key={item.section}
          type="button"
          data-section={item.section}
          className={section === item.section ? 'on' : undefined}
          aria-current={section === item.section ? 'page' : undefined}
          onClick={() => {
            setSuggesting(false)
            setSection(item.section)
          }}
        >
          <Icon name={item.icon} />
          {item.label}
        </button>
      ))}
    </>
  )

  const page = pageOf(section, { app, project, board, setSection, saveAll, suggesting, setSuggesting })
  return (
    <form
      className="settings-window"
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
      onSubmit={e => {
        e.preventDefault()
        void saveAll()
      }}
    >
      <nav className="set-nav" aria-label="Settings sections">
        {nav('Corkboard', APP_NAV)}
        {hasProject &&
          nav(
            <>
              Project <span className="set-grp-name">· {project.project!.name}</span>
            </>,
            PROJECT_NAV,
          )}
        {hasBoard &&
          nav(
            <>
              Board <span className="set-grp-name">· {board.board!.meta.title}</span>
            </>,
            BOARD_NAV,
          )}
      </nav>
      <div className="set-main">
        <header className="set-head">
          <h2>{page.title}</h2>
          {page.sub && <p>{page.sub}</p>}
        </header>
        <div className="set-body">{page.body}</div>
        {!suggesting && (
          <footer className="set-foot">
            <button type="button" className="ghost" onClick={() => actions.setModal(null)}>
              Cancel
            </button>
            <button type="submit" className="accent" disabled={busy}>
              Save
            </button>
          </footer>
        )}
      </div>
    </form>
  )
}

type PageProps = {
  app: AppDraft
  project: ProjectDraft
  board: BoardDraft
  setSection: (section: SettingsSection) => void
  saveAll: () => Promise<boolean>
  suggesting: boolean
  setSuggesting: (on: boolean) => void
}

function pageOf(section: SettingsSection, p: PageProps): { title: string; sub?: ReactNode; body: ReactNode } {
  const name = p.project.project?.name ?? ''
  const boardTitle = p.board.board?.meta.title ?? ''
  switch (section) {
    case 'general':
      return { title: 'General', sub: "Corkboard's own, for every project: kept on this machine, never synced.", body: <AppGeneral app={p.app} /> }
    case 'agents':
      return {
        title: 'Agents',
        sub: 'The agent CLIs a card can start a session with. A feature an agent lacks is turned off for it.',
        body: <Agents app={p.app} saveAll={p.saveAll} />,
      }
    case 'notifications':
      return { title: 'Notifications', sub: 'When a session changes state while the window is in the background.', body: <Notifications app={p.app} /> }
    case 'project':
      return { title: name, sub: 'The project: one board repo, and the code folder its sessions start in.', body: <ProjectGeneral project={p.project} /> }
    case 'colours':
      return {
        title: 'Colours',
        sub: (
          <>
            {name}'s colours and icon, in <code>theme.json</code> and <code>project.json</code>: every machine shows them. The
            window takes them whenever one of its boards is in front.
          </>
        ),
        body: <ProjectColours project={p.project} suggesting={p.suggesting} setSuggesting={p.setSuggesting} />,
      }
    case 'agent':
      return { title: 'Agent', sub: `Which agent ${name}'s sessions start with, unless a menu picks another.`, body: <ProjectAgent project={p.project} /> }
    case 'work':
      return {
        title: 'Work mode',
        sub: "For a project whose code repos are shared with teammates or clients: no card id goes into the code repo.",
        body: <WorkMode project={p.project} />,
      }
    case 'archive':
      return {
        title: 'Archive',
        sub: `What ${name} has archived, from every one of its boards, each with Restore.`,
        body: <ArchiveSection project={p.project.project!.id} />,
      }
    case 'board':
      return { title: boardTitle, sub: `A board of ${name}.`, body: <BoardGeneral board={p.board} project={p.project.project} setSection={p.setSection} /> }
    case 'repos':
      return { title: 'Code repos', sub: "Where its cards' work happens. Child boards inherit them.", body: <RepoFields board={p.board} work={!!p.project.project?.work} /> }
    case 'run':
      return { title: 'Run', sub: "The command the status bar's Run starts, in a session of its own. Child boards inherit it.", body: <RunFields board={p.board} /> }
    case 'lists':
      return { title: 'Lists', sub: 'Their order and titles, and which ones complete their cards.', body: <Lists board={p.board} /> }
    case 'flow':
      return { title: 'Flow and prompts', sub: 'Where tackled and finished cards go, and what every prompt adds.', body: <Flow board={p.board} /> }
  }
}

/* ---- Corkboard ----------------------------------------------------------------------------- */

function AppGeneral({ app }: { app: AppDraft }) {
  const desktopApp = useStore(s => s.desktop)
  return (
    <Group title="Discussions">
      <Row
        name="Discuss opens in"
        kept="machine"
        help={
          <>
            Where the card's <em>Discuss</em> starts its conversation; the right-click menus offer both, this one first.{' '}
            {desktopApp
              ? 'Claude desktop falls back to a terminal on a machine without it.'
              : "The Claude desktop app isn't found on this machine, so Discuss opens in a terminal whichever is picked."}
          </>
        }
      >
        <select aria-label="Discuss opens in" value={app.draft.discussIn} onChange={e => app.set({ discussIn: e.target.value as DiscussIn })}>
          <option value="terminal">Terminal</option>
          <option value="desktop">Claude desktop</option>
        </select>
      </Row>
    </Group>
  )
}

/** Whether this machine has an agent: what the last look found, Claude Code until it is asked. */
function useInstalled(): (agent: AgentDefinition) => { installed: boolean; version?: string; known: boolean } {
  const agents = useStore(s => s.agents)
  return agent => {
    const info = agents.find(i => i.id === agent.id)
    return { installed: info ? info.installed : agent.id === 'claude', version: info?.version, known: !!info }
  }
}

/** An agent's capabilities as chips, a missing one struck through, then the file it reads. */
function CapChips({ agent }: { agent: AgentDefinition }) {
  return (
    <div className="caps">
      {agentCapabilities(agent).map(c => (
        <span key={c.key} className={`cap${c.on ? '' : ' off'}`} data-cap={c.key}>
          {c.label}
        </span>
      ))}
      <span className="cap" data-cap="instructions">
        Reads {agent.instructions}
      </span>
    </div>
  )
}

function Agents({ app, saveAll }: { app: AppDraft; saveAll: () => Promise<boolean> }) {
  const found = useInstalled()
  const [looking, setLooking] = useState(false)
  const { accounts, check, checking } = useAccounts()
  const { draft, set, saved } = app
  const lookAgain = async () => {
    setLooking(true)
    try {
      await actions.refreshAgents(true)
    } finally {
      setLooking(false)
    }
  }
  // Saves the settings (the folder among them) and signs in, in a terminal tab the window would hide.
  const signIn = async () => {
    if (!(await saveAll())) return
    try {
      await api.claude.signIn(draft.workDir.trim())
    } catch (error) {
      actions.toast((error as Error).message, 'error')
    }
  }
  const oneLogin = AGENTS.filter(a => !a.account)
  return (
    <>
      <Group
        title={
          <>
            On this machine
            <button type="button" className="link small" disabled={looking} onClick={() => void lookAgain()}>
              Look again
            </button>
          </>
        }
      >
        {AGENTS.map(agent => {
          const { installed, version, known } = found(agent)
          const isDefault = draft.agent === agent.id
          return (
            <div key={agent.id} className={`agent-row${installed ? '' : ' missing'}`} data-agent={agent.id}>
              <div className="agent-who">
                <b>{agent.name}</b>
                <span className="agent-version">
                  <code>{agent.bin}</code>{' '}
                  {!known ? 'looking…' : installed ? (version ?? 'found') : "isn't found on this machine"}
                </span>
              </div>
              <div className="agent-side">
                <label className={`radio${isDefault ? ' on' : ''}`} title="The agent the tackle and discuss buttons start, unless a project picks its own">
                  <input
                    type="radio"
                    name="default-agent"
                    aria-label={`${agent.name} as the default agent`}
                    checked={isDefault}
                    disabled={!installed && !isDefault}
                    onChange={() => set({ agent: agent.id })}
                  />
                  Default
                </label>
                {agent.update && installed && (
                  <button
                    type="button"
                    className="small"
                    title={`Runs \`${[agent.bin, ...agent.update].join(' ')}\` in a terminal tab`}
                    onClick={() => void actions.updateAgent(agent.id)}
                  >
                    Update
                  </button>
                )}
              </div>
              <CapChips agent={agent} />
            </div>
          )
        })}
      </Group>
      <Group title="Accounts">
        <Row
          name="Claude Code, usual account"
          help={
            <span className="account-line" data-account="personal">
              {accounts ? describeAccount(accounts.personal) : 'checking…'}
            </span>
          }
        >
          <button type="button" className="small" disabled={checking} onClick={() => void check()}>
            Check again
          </button>
        </Row>
        <Row
          name="Claude Code, work account"
          kept="machine"
          help={
            <>
              A config folder of its own (<code>CLAUDE_CONFIG_DIR</code>): every session of a work-mode project runs under it,
              its shell tabs too. Claude desktop runs under whoever is signed in to it.
              {saved.workDir && draft.workDir.trim() === saved.workDir && (
                <span className="account-line" data-account="work">
                  Work account: {accounts?.work ? describeAccount(accounts.work) : 'checking…'}
                </span>
              )}
            </>
          }
        >
          <input
            aria-label="Work Claude account"
            value={draft.workDir}
            placeholder="(none: your usual account)"
            spellCheck={false}
            onChange={e => set({ workDir: e.target.value })}
          />
          <button
            type="button"
            className="small"
            aria-label="Choose the work account's folder"
            onClick={async () => {
              const folder = await api.config.pickFolder("The work Claude account's config folder")
              if (folder) set({ workDir: folder })
            }}
          >
            Browse…
          </button>
          <button
            type="button"
            className="small"
            disabled={!draft.workDir.trim()}
            title="Saves the settings and runs claude auth login for the work folder in a terminal tab; Check again once it's done"
            onClick={() => void signIn()}
          >
            Sign in…
          </button>
        </Row>
        {oneLogin.length > 0 && (
          <Row
            name={oneLogin.map(a => a.name).join(', ')}
            help="One login each, with no folder to point elsewhere: a work project's sessions use it too."
          >
            <span className="muted small">one account</span>
          </Row>
        )}
      </Group>
      {accounts && <OverridesWarning names={accounts.overrides} />}
    </>
  )
}

function Notifications({ app }: { app: AppDraft }) {
  const { draft, set } = app
  const [tried, setTried] = useState<{ command: string; error: string | null } | null>(null)
  const [busy, setBusy] = useState(false)
  const tryIt = async () => {
    setBusy(true)
    try {
      setTried({ command: draft.command, error: await api.config.tryNotify(draft.command) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Group>
      <Row
        name="Desktop notifications"
        kept="machine"
        help="The system's own notification when a session finishes a turn, or stops on an error, while the window is in the background. Clicking it brings Corkboard up on that tab."
      >
        <Toggle label="Desktop notifications" checked={draft.desktop} onChange={desktop => set({ desktop })} />
      </Row>
      <Row
        name="Tell me when Claude asks for a permission"
        kept="machine"
        help={
          <>
            The tab's badge says it either way. Turned on, a permission ask gets a desktop notification too, and the
            notification program its <code>permission</code> event. Only a session with the companion mod tells it apart.
          </>
        }
      >
        <Toggle label="Tell me when Claude asks for a permission" checked={draft.permission} onChange={permission => set({ permission })} />
      </Row>
      <Row
        name="Notification program"
        kept="machine"
        help="Run every time a terminal tab changes state: a script or program, with no arguments. For a sound, a lamp or a push to your phone; leave it empty for none."
      >
        <input aria-label="Notification program" value={draft.command} placeholder="(none)" spellCheck={false} onChange={e => set({ command: e.target.value })} />
        <button
          type="button"
          className="small"
          onClick={async () => {
            const file = await api.config.pickFile('The notification program')
            if (file) set({ command: file })
          }}
        >
          Browse…
        </button>
        <button type="button" className="small" disabled={!draft.command.trim() || busy} onClick={() => void tryIt()}>
          Try it
        </button>
      </Row>
      <Row
        wide
        name="What it gets"
        help={
          <>
            The event (<code>working</code>, <code>waiting</code> for your turn, <code>error</code> when a turn died,{' '}
            <code>permission</code> if chosen above, <code>shell</code> once the agent left, <code>exit</code>), the status
            before it and the tab's title as arguments, and the lot in <code>CORKBOARD_EVENT</code>,{' '}
            <code>CORKBOARD_PREVIOUS</code>, <code>CORKBOARD_TITLE</code>, <code>CORKBOARD_CARDS</code>,{' '}
            <code>CORKBOARD_CWD</code>, <code>CORKBOARD_TERMINAL</code>, <code>CORKBOARD_KIND</code>,{' '}
            <code>CORKBOARD_RESUMED</code> and <code>CORKBOARD_EXIT_CODE</code>.
            {tried && tried.command === draft.command && (
              <span className={tried.error ? 'notify-try danger' : 'notify-try success'}>
                {tried.error ? `It failed: ${tried.error}` : 'It ran (with the event test).'}
              </span>
            )}
          </>
        }
      />
    </Group>
  )
}

/* ---- the project --------------------------------------------------------------------------- */

/** The instructions files the board repo has, as the side panel's project knows them. */
function hasGuideFile(project: ProjectNode, file: string): boolean {
  if (file === BOARD_GUIDE_FILE) return project.guide
  if (file === AGENTS_GUIDE_FILE) return !!project.agentsGuide
  return false
}

function ProjectGeneral({ project: p }: { project: ProjectDraft }) {
  const found = useInstalled()
  const project = p.project!
  const { draft, set } = p
  // A guide for each file the agents on this machine read, and for any the repo has already.
  const files = instructionsFiles(AGENTS.filter(a => found(a).installed || hasGuideFile(project, a.instructions)))
  return (
    <>
      <Group>
        <Row name="Name" kept="machine">
          <input aria-label="Name" value={draft.name} onChange={e => set({ name: e.target.value })} />
        </Row>
        <Row name="Board repo" help="The folder of its boards, a git repo the app commits and syncs.">
          <code className="path">{project.root}</code>
        </Row>
        <Row
          name="Code folder on this machine"
          kept="machine"
          help="Every board's fallback: a board's sessions start here unless it, or a parent board, names a code repo of its own that exists on this machine."
        >
          <input aria-label="Code folder on this machine" value={draft.codeRepo} placeholder="(none)" onChange={e => set({ codeRepo: e.target.value })} />
          <button
            type="button"
            className="small"
            onClick={async () => {
              const folder = await api.projects.pickFolder('The code folder')
              if (folder) set({ codeRepo: folder })
            }}
          >
            Browse…
          </button>
        </Row>
        {project.boards.length > 0 && (
          <Row
            name="Main board"
            kept="repo"
            help="The board a click on the project opens, one of its top-level boards. It can't be deleted or moved to another project while it is the main one."
          >
            <select aria-label="Main board" value={draft.mainBoard} onChange={e => set({ mainBoard: e.target.value })}>
              {project.boards
                .filter(b => !b.archived)
                .map(b => (
                  <option key={b.path} value={b.path}>
                    {b.title}
                  </option>
                ))}
            </select>
          </Row>
        )}
      </Group>
      <Group title="Board guides">
        <Row
          name="The card format, for each agent"
          kept="repo"
          help={`Each agent reads its own instructions file in the board repo: ${BOARD_GUIDE_FILE} holds the guide, ${AGENTS_GUIDE_FILE} points to it. Added now, beside any already there; the app commits them.`}
        >
          {files.map(file =>
            hasGuideFile(project, file) ? (
              <span key={file} className="cap guide-file" data-guide={file}>
                {file} ✓
              </span>
            ) : (
              <button key={file} type="button" className="small" data-guide={file} onClick={() => void actions.addGuide(project.id)}>
                Add {file}
              </button>
            ),
          )}
        </Row>
      </Group>
    </>
  )
}

function ProjectColours({
  project: p,
  suggesting,
  setSuggesting,
}: {
  project: ProjectDraft
  suggesting: boolean
  setSuggesting: (on: boolean) => void
}) {
  const project = p.project!
  const { draft, set } = p
  const iconInput = useRef<HTMLInputElement>(null)
  const suggester = useStore(s => {
    const chosen = agentOf(s.config?.projectAgents?.[project.id] ?? s.config?.defaultAgent)
    return chosen.headless ? chosen : agentOf()
  })
  if (suggesting) {
    return (
      <SuggestTheme
        id={project.id}
        name={project.name}
        onAccept={(next, nextIcon) => {
          p.took(next, nextIcon)
          setSuggesting(false)
        }}
        onClose={() => setSuggesting(false)}
      />
    )
  }
  // A suggestion reads the code folder the project has on this machine, the saved one: a folder
  // typed into General is not there to read until it is saved.
  const repoSaved = !!project.codeRepo && draft.codeRepo.trim() === project.codeRepo
  return (
    <>
      <Group title="Theme">
        <div className="sg-pad">
          <ThemeTiles theme={draft.theme} onChange={theme => set({ theme })} />
        </div>
      </Group>
      <Group title="Colours">
        <Row wide name="Each colour" kept="repo" help="A colour left unset is mixed from the others.">
          <ThemeColors theme={draft.theme} onChange={theme => set({ theme })} />
        </Row>
      </Group>
      <Group title="Icon">
        <Row name="Icon" kept="repo" help="Shown in place of the colour swatch wherever the project is named. Scaled down to 64 px.">
          <span className="icon-preview">
            <ProjectMark project={{ icon: draft.icon, theme: draft.theme ?? undefined }} always />
          </span>
          <button type="button" className="small" onClick={() => iconInput.current?.click()}>
            {draft.icon ? 'Change image…' : 'Choose an image…'}
          </button>
          <input
            ref={iconInput}
            type="file"
            accept="image/*"
            aria-label="Icon image"
            hidden
            onChange={async e => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (!file) return
              try {
                set({ icon: await iconFromFile(file) })
              } catch (error) {
                actions.toast((error as Error).message, 'error')
              }
            }}
          />
          {draft.icon && (
            <button type="button" className="small" onClick={() => set({ icon: undefined })}>
              Clear
            </button>
          )}
        </Row>
        <Row
          name="Suggest from the code repo"
          help={
            <>
              {suggester.name} reads the code folder for the colours and the logo the project already uses (CSS variables, a
              theme file, a favicon, the README's images) and proposes a theme and an icon. Nothing is written until you
              accept it.
              {!project.codeRepo ? ' It needs a code folder (General), saved.' : !repoSaved ? ' Save the code folder first.' : ''}
            </>
          }
        >
          <button type="button" className="small" disabled={!repoSaved} onClick={() => setSuggesting(true)}>
            Suggest from the code repo…
          </button>
        </Row>
      </Group>
    </>
  )
}

/**
 * The agent CLIs as a select's options: each one this machine has, then those it lacks, greyed (one
 * already chosen stays pickable, so a setting made elsewhere still shows).
 */
function AgentOptions({ current }: { current?: string }) {
  const found = useInstalled()
  return (
    <>
      {AGENTS.map(a => {
        const { installed, version } = found(a)
        return (
          <option key={a.id} value={a.id} disabled={!installed && a.id !== current}>
            {a.name}
            {version ? ` ${version}` : ''}
            {installed ? '' : ' (not installed)'}
          </option>
        )
      })}
    </>
  )
}

function ProjectAgent({ project: p }: { project: ProjectDraft }) {
  const defaultAgent = useStore(s => agentOf(s.config?.defaultAgent))
  const { draft, set, saved } = p
  const chosen = agentOf(draft.agent || defaultAgent.id)
  return (
    <Group>
      <Row
        name="Sessions start with"
        kept="machine"
        help="The agent CLI this project's tackle and discuss buttons start. This machine's choice, not the board repo's: another machine may not have the agent."
      >
        <select aria-label="Project agent" value={draft.agent} onChange={e => set({ agent: e.target.value })}>
          <option value="">The app's default ({defaultAgent.name})</option>
          <AgentOptions current={saved.agent} />
        </select>
      </Row>
      <Row wide name={`${chosen.name} here`} help="What its sessions can do: a feature it lacks is off for them.">
        <CapChips agent={chosen} />
      </Row>
    </Group>
  )
}

function WorkMode({ project: p }: { project: ProjectDraft }) {
  const project = p.project!
  const { draft, set } = p
  const { accounts } = useAccounts(draft.work)
  // The boards whose card prefix is their Jira project's: their card ids look like Jira keys.
  const clashing = flatten(project.boards).filter(b => b.jiraPrefixes.includes(b.key))
  return (
    <Group>
      <Row
        name="Work mode"
        kept="repo"
        help={
          <>
            For code repos shared with teammates or clients, where Jira tracks the work. Every session of every board keeps
            the card ids out of the code repo (commits, branches, PRs, code) and names the card's Jira key instead. Kept in{' '}
            <code>project.json</code>, so every machine follows it, as long as it runs a build that knows the flag.
          </>
        }
      >
        <Toggle label="Work mode" checked={draft.work} onChange={work => set({ work })} />
      </Row>
      {draft.work && (
        <Row
          name="Jira ticket URL"
          kept="repo"
          help={
            <>
              Where a card's Jira key opens: <code>&lt;ticket&gt;</code> is replaced by the key, or the key is added at the end.
              {draft.ticketUrl.trim() && !isTicketUrl(draft.ticketUrl) && (
                <span className="key-hint"> An http:// or https:// address; anything else is dropped on save.</span>
              )}
            </>
          }
        >
          <input
            aria-label="Jira ticket URL"
            value={draft.ticketUrl}
            placeholder="https://example.atlassian.net/browse/<ticket>"
            spellCheck={false}
            onChange={e => set({ ticketUrl: e.target.value })}
          />
        </Row>
      )}
      {draft.work && (
        <Row
          name="Sessions run under"
          help={
            <>
              <span className="account-line" data-account="project">
                {!accounts
                  ? 'Sessions run under: checking…'
                  : accounts.work
                    ? `Sessions run under the work account: ${describeAccount(accounts.work)}${accounts.work.loggedIn ? '' : ' (sign in from Settings, Agents)'}`
                    : `Sessions run under your usual account: ${describeAccount(accounts.personal)}. Set a work Claude account in Settings, Agents, to keep them apart.`}
              </span>
              {accounts && <OverridesWarning names={accounts.overrides} />}
            </>
          }
        />
      )}
      {draft.work && clashing.length > 0 && (
        <Row
          name="Card keys"
          help={
            <span className="key-hint">
              The card prefix of {clashing.map(b => `${b.title} (${b.key})`).join(', ')} is also the prefix of{' '}
              {clashing.length > 1 ? 'their' : 'its'} cards' Jira keys, so a card id looks like a Jira key. Sessions tell them
              apart by the keys set on the cards, but a new board is better off with a prefix of its own; changing an existing
              board's prefix means renumbering its cards.
            </span>
          }
        />
      )}
    </Group>
  )
}

/* ---- the board ----------------------------------------------------------------------------- */

function BoardGeneral({
  board: b,
  project,
  setSection,
}: {
  board: BoardDraft
  project: ProjectNode | undefined
  setSection: (section: SettingsSection) => void
}) {
  const meta = b.meta!
  return (
    <Group>
      <Row name="Title" kept="repo">
        <input aria-label="Title" value={meta.title} onChange={e => b.setMeta({ ...meta, title: e.target.value })} />
      </Row>
      <Row name="Card key" kept="repo" help="The prefix of its card ids, unique in the board repo. Fixed: its cards are numbered by it.">
        <code className="board-key">{meta.key}</code>
      </Row>
      <BoardPlace path={b.board?.path} />
      {project && (
        <Row
          name="Colours"
          help={`${project.name}'s colours (${project.theme ? (project.theme.name ?? 'Custom') : 'Default'}) are every board's in it, and its code folder every board's fallback.`}
        >
          <span className="theme-pointer">
            <ProjectMark project={project} always />
            <button type="button" className="small" onClick={() => setSection('colours')}>
              {project.theme ? (project.theme.name ?? 'Custom') : 'Default'} colours…
            </button>
          </span>
        </Row>
      )}
    </Group>
  )
}

/**
 * Where the board is in its project: in which board, or at the top level, and *Move…*, the board
 * menu's *Move into board…* and *Move out to the top level*.
 */
function BoardPlace({ path }: { path: string | undefined }) {
  const tree = useStore(s => s.tree)
  const node = path ? findNode(tree, path) : undefined
  if (!node) return null
  const parent = path!.includes('/') ? flatten(tree).find(n => n.children.some(c => c.path === path)) : undefined
  const items = moveWithinItems(node)
  return (
    <Row name="Place" help="Its folder in the board repo, child boards and all, moves with it; its cards and ids stay as they are.">
      <span className="board-place">
        <span>{parent ? `In “${parent.title}”` : 'At the top level'}</span>
        <button type="button" className="small" disabled={!items.length} onClick={e => openMenuFrom(e.currentTarget, items)}>
          Move…
        </button>
      </span>
    </Row>
  )
}

/** Why a board's code repo is the one in use, from the setting the store found it in. */
function codeRepoWhy(from: CodeRepoFrom | undefined): string {
  switch (from) {
    case 'local':
      return "this board's path on this machine"
    case 'shared':
      return "this board's shared path"
    case 'parent-local':
      return "inherited from a parent board's path on this machine"
    case 'parent-shared':
      return "inherited from a parent board's shared path"
    default:
      return "the project's code folder"
  }
}

/**
 * The board's code repos: one, as most boards have, is a shared path and this machine's; several
 * (a game and its engine, a backend and a frontend) each get a name and a word on what they are,
 * which cards and prompts use. The first is the main one, where sessions start.
 */
function RepoFields({ board: b, work }: { board: BoardDraft; work: boolean }) {
  const board = b.board!
  const { rows, setRows } = b
  const several = rows.length > 1
  const inherited = !repoDefs(board.meta) && !board.meta.codeRepo && board.codeRepoFrom !== 'local' ? board.repos : undefined
  const set = (i: number, patch: Partial<RepoRow>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const used = (board.repos ?? []).filter(r => r.path)
  return (
    <>
      <p className="set-note">
        Where this board's sessions start, and whose commits {work ? "that name a card's Jira key" : 'with Card: trailers'} show
        on the cards.
        {several && ' A session starts in the first repo its cards touch and gets the others too; a card says which it touches, all of them by default.'}
      </p>
      {rows.map((row, i) => (
        <Group
          key={i}
          label={`Code repo ${i + 1}`}
          title={several ? (i === 0 ? `${rowName(row) || 'Repo 1'}: the main repo, where sessions start` : rowName(row) || `Repo ${i + 1}`) : undefined}
        >
          {several && (
            <Row name="Name" kept="repo" help="What cards and prompts call it.">
              <input
                aria-label="Name"
                value={row.name}
                placeholder={rowName({ ...row, name: '' }) || (i === 0 ? 'game' : 'engine')}
                onChange={e => set(i, { name: e.target.value })}
              />
            </Row>
          )}
          {several && (
            <Row name="What it is" kept="repo" help="A word on it, for the prompts.">
              <input
                aria-label="What it is"
                value={row.about}
                placeholder={i === 0 ? 'the game' : 'the engine fork the game builds on'}
                onChange={e => set(i, { about: e.target.value })}
              />
            </Row>
          )}
          <Row
            name="Shared path"
            kept="repo"
            help={
              i === 0 ? (
                <>
                  For every machine; may be relative to the board repo (<code>../godot-shooter</code>). Used where that folder
                  exists.
                </>
              ) : undefined
            }
          >
            <input
              aria-label="Shared path"
              value={row.path}
              placeholder={!several && inherited?.[0]?.path ? `${inherited[0].path} (inherited)` : '/path/to/the/repo'}
              onChange={e => set(i, { path: e.target.value })}
            />
          </Row>
          <Row
            name="Path on this machine"
            kept="machine"
            help={i === 0 ? 'For a repo that sits at another path on your other machine; it wins over the shared one.' : undefined}
          >
            <input aria-label="Path on this machine" value={row.local} placeholder="(the shared path)" onChange={e => set(i, { local: e.target.value })} />
            <button
              type="button"
              className="small"
              onClick={async () => {
                const picked = await api.config.pickFolder('The code repo on this machine')
                if (picked) set(i, { local: picked })
              }}
            >
              Browse…
            </button>
          </Row>
          {several && (
            <Row name="">
              {i > 0 && (
                <button
                  type="button"
                  className="small"
                  title="Make it the main repo, where sessions start"
                  onClick={() => setRows([row, ...rows.filter((_, j) => j !== i)])}
                >
                  Make main
                </button>
              )}
              <button type="button" className="small" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                Remove
              </button>
            </Row>
          )}
        </Group>
      ))}
      <div>
        <button
          type="button"
          className="small"
          title="For cards whose work spans several repos: a game and its engine, a backend and a frontend"
          onClick={() => setRows([...rows, { name: '', path: '', about: '', local: '' }])}
        >
          Add a code repo
        </button>
      </div>
      <p className="code-repo-used set-note">
        {used.length > 1 ? (
          <>
            Uses{' '}
            {used.map((r, i) => (
              <span key={r.name}>
                {i ? ', ' : ''}
                {r.name} at <code>{r.path}</code>
              </span>
            ))}
            {used.length < (board.repos?.length ?? 0) ? '; the others are not on this machine' : ''}
          </>
        ) : board.codeRepo ? (
          <>
            Uses <code>{board.codeRepo}</code>: {codeRepoWhy(board.codeRepoFrom)}
          </>
        ) : (
          'Uses no code repo: neither this board, a parent board nor the project names one that exists here'
        )}
        {used.length <= 1 && board.meta.codeRepo && board.codeRepoFrom !== 'local' && board.codeRepoFrom !== 'shared'
          ? " (this board's shared path isn't on this machine)."
          : '.'}
      </p>
    </>
  )
}

/**
 * The run commands the status bar's Run buttons start: the board's, in the main code repo,
 * which child boards inherit; and with several repos, one for each of the others, in its own.
 */
function RunFields({ board: b }: { board: BoardDraft }) {
  const { rows, setRows, runInherited } = b
  const several = rows.length > 1
  const set = (i: number, patch: Partial<BoardRun>) =>
    setRows(rows.map((r, j) => (j === i ? { ...r, run: { ...runObject(r.run), ...patch } } : r)))
  return (
    <>
      {rows.map((row, i) => (
        <Group key={i} title={several ? rowName(row) || `Repo ${i + 1}` : undefined} label={several ? `Run in code repo ${i + 1}` : undefined}>
          <Row
            name="Command"
            kept="repo"
            help={
              i === 0
                ? `A command line for the shell of the machine it runs on, in the ${several ? "repo's" : "main code repo's"} checkout (never a session's worktree).`
                : undefined
            }
          >
            <input
              className="mono"
              aria-label={several ? `Command in ${rowName(row) || `repo ${i + 1}`}` : 'Command'}
              value={runObject(row.run).command}
              placeholder={i === 0 && runInherited ? `${runInherited} (inherited)` : i === 0 ? 'npm run dev' : '(none)'}
              onChange={e => set(i, { command: e.target.value })}
            />
          </Row>
          <Row name="Close the tab when it ends" kept="repo" help="Unset, the tab stays once the command ends, so its output can be read.">
            <Toggle label="Close the tab when it ends" checked={!!runObject(row.run).close} onChange={close => set(i, { close })} />
          </Row>
        </Group>
      ))}
    </>
  )
}

function Lists({ board: b }: { board: BoardDraft }) {
  const board = b.board!
  const meta = b.meta!
  const setMeta = b.setMeta
  const counts = new Map<string, number>()
  for (const card of board.cards) if (card.list && !card.archived) counts.set(card.list, (counts.get(card.list) ?? 0) + 1)
  // A list with no colour of its own shows the colour of its place, so anything that changes the
  // places writes down what each list shows first: the lists keep their colours past the move.
  const setList = (index: number, list: ListDef | null) => {
    const lists = list ? [...meta.lists] : freezeListColors(meta.lists)
    if (list) lists[index] = list
    else lists.splice(index, 1)
    setMeta({ ...meta, lists })
  }
  const moveList = (index: number, by: number) => {
    const lists = freezeListColors(meta.lists)
    const [item] = lists.splice(index, 1)
    lists.splice(Math.max(0, Math.min(lists.length, index + by)), 0, item)
    setMeta({ ...meta, lists })
  }
  const addList = () => {
    let id = 'new-list'
    for (let n = 2; meta.lists.some(l => l.id === id); n++) id = `new-list-${n}`
    setMeta({ ...meta, lists: [...meta.lists, { id, title: 'New list' }] })
  }
  return (
    <>
      <Group>
        <Row wide name="Lists" kept="repo" help="A list marked complete ticks a card moved in and unticks one moved out. A list with cards can't be removed.">
          <ul className="list-editor">
            {meta.lists.map((list, i) => (
              <li key={list.id} className={list.archived ? 'archived' : ''}>
                <input value={list.title} onChange={e => setList(i, { ...list, title: e.target.value })} aria-label={`List ${i + 1} title`} />
                {list.archived ? (
                  <button type="button" className="small" onClick={() => setList(i, { ...list, archived: undefined })}>
                    Restore
                  </button>
                ) : (
                  <span className="muted mono small" title="The id cards store; fixed once created">
                    {list.id}
                  </span>
                )}
                <label className="list-complete small" title="Moving a card in ticks it complete; moving it out unticks it">
                  <input
                    type="checkbox"
                    checked={listCompletes(meta, list.id)}
                    onChange={e => setMeta({ ...meta, lists: setListComplete(meta, list.id, e.target.checked) })}
                  />
                  complete
                </label>
                <span className="muted small">{counts.get(list.id) ?? 0}</span>
                <button type="button" className="icon-button small" disabled={i === 0} onClick={() => moveList(i, -1)} aria-label="Move up">
                  ↑
                </button>
                <button
                  type="button"
                  className="icon-button small"
                  disabled={i === meta.lists.length - 1}
                  onClick={() => moveList(i, 1)}
                  aria-label="Move down"
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="icon-button small"
                  disabled={(counts.get(list.id) ?? 0) > 0}
                  title={(counts.get(list.id) ?? 0) > 0 ? 'Move its cards out first' : 'Remove list'}
                  onClick={() => setList(i, null)}
                  aria-label="Remove list"
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        </Row>
      </Group>
      <div>
        <button type="button" className="small" onClick={addList}>
          Add a list
        </button>
      </div>
    </>
  )
}

function Flow({ board: b }: { board: BoardDraft }) {
  const meta = b.meta!
  const setMeta = b.setMeta
  return (
    <>
      <Group>
        <Row name="Tackling moves cards to" kept="repo" help="Where a card goes as a session starts on it.">
          <select
            aria-label="Tackling moves cards to"
            value={meta.flow?.doing ?? ''}
            onChange={e => setMeta({ ...meta, flow: { ...meta.flow, doing: e.target.value || undefined } })}
          >
            <option value="">(leave them where they are)</option>
            {meta.lists.map(l => (
              <option key={l.id} value={l.id}>
                {l.title}
              </option>
            ))}
          </select>
        </Row>
        <Row name="Finished cards move to" kept="repo" help="Where a session moves a card it finished.">
          <select
            aria-label="Finished cards move to"
            value={meta.flow?.done ?? ''}
            onChange={e => setMeta({ ...meta, flow: { ...meta.flow, done: e.target.value || undefined } })}
          >
            <option value="">(nowhere: I move them)</option>
            {meta.lists.map(l => (
              <option key={l.id} value={l.id}>
                {l.title}
              </option>
            ))}
          </select>
        </Row>
      </Group>
      <Group title="Prompt notes">
        <Row wide name="Added to every prompt" kept="repo" help="For every agent, tackle and discuss alike.">
          <textarea
            aria-label="Prompt notes"
            rows={4}
            value={meta.promptNotes ?? ''}
            placeholder="e.g. “Hand each self-contained card to the opus-xhigh agent.”"
            onChange={e => setMeta({ ...meta, promptNotes: e.target.value })}
          />
        </Row>
      </Group>
    </>
  )
}
