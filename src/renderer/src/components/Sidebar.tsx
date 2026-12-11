import { closestCenter, DndContext, PointerSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { arrayMove, SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useMemo, type CSSProperties, type ReactNode } from 'react'
import { sideBoards } from '@shared/project'
import { sessionProject } from '@shared/sessions'
import { inOrder } from '@shared/sideorder'
import { projectTab } from '@shared/tabs'
import type { BoardNode, ProjectNode, PtyInfo, Renumber, SyncStatus, UpdateStatus } from '@shared/types'
import { actions, api, flatten, projectIdOf, sessionInFront, useStore } from '../state'
import { discussPlaces } from '../menus'
import { discussBoard, untangleCards } from '../tackle'
import { openContextMenu, type MenuItem } from './ContextMenu'
import { Icon } from './Icon'
import { ProjectMark } from './ProjectMark'
import { sessionKind, sessionMenu, sessionState } from './SessionView'

/** The menu of the side panel's own space: its header, and below the projects. */
const panelMenu = (): MenuItem[] => [{ label: 'Add project…', onSelect: () => actions.setModal({ kind: 'addProject' }) }]

/** The width of the side panel folded to its rail. */
export const RAIL_WIDTH = 48

export function Sidebar() {
  const order = useStore(s => s.config?.order?.projects)
  const projects = inOrder(useStore(s => s.projects), p => p.id, order)
  const collapsed = useStore(s => s.sidebarCollapsed)

  if (collapsed) return <Rail projects={projects} />
  return (
    <aside className="sidebar">
      <div className="sidebar-head" onContextMenu={e => openContextMenu(e, panelMenu())}>
        <span className="brand">Corkboard</span>
        <button className="icon-button" title="Add project" onClick={() => actions.setModal({ kind: 'addProject' })}>
          +
        </button>
        <SettingsButton />
        <FoldButton collapsed={false} />
      </div>
      {/* A row's own menu stops here (`openContextMenu` stops the event), so this one is the
          space around and below them. */}
      <div className="tree" role="tree" onContextMenu={e => openContextMenu(e, panelMenu())}>
        <Reorder ids={projects.map(p => p.id)} onReorder={ids => void actions.reorder('projects', ids)}>
          {projects.map(project => (
            <ProjectRow key={project.id} project={project} />
          ))}
        </Reorder>
        {!projects.length && <p className="muted pad">No projects yet.</p>}
        <OtherSessions projects={projects} />
      </div>
      <footer className="sidebar-foot">
        <UpdateLine />
        <ClaudeLine />
      </footer>
      <ResizeHandle />
    </aside>
  )
}

/**
 * The side panel folded: its button, the settings' gear under it, and a mark per project (its icon,
 * else its swatch), which opens the project's main board as its row does. Nothing else: no boards,
 * no footer, no flyout; to see the boards, it unfolds again.
 */
function Rail({ projects }: { projects: ProjectNode[] }) {
  const activeProject = useStore(s => (s.activeTab ? projectIdOf(s.activeTab) : null))
  return (
    <aside className="sidebar rail">
      <div className="sidebar-head" onContextMenu={e => openContextMenu(e, panelMenu())}>
        <FoldButton collapsed />
        <SettingsButton />
      </div>
      <nav className="rail-marks" onContextMenu={e => openContextMenu(e, panelMenu())}>
        {projects.map(project => (
          <button
            key={project.id}
            className={`rail-mark${activeProject === project.id ? ' active' : ''}`}
            data-project={project.id}
            title={project.name}
            aria-label={project.name}
            onClick={() => project.mainBoard && void actions.openBoard(project.mainBoard)}
            onContextMenu={e => openContextMenu(e, projectMenu(project))}
          >
            <ProjectMark project={project} always />
          </button>
        ))}
      </nav>
    </aside>
  )
}

/** The one way to Corkboard settings, in the header of the panel and of its rail alike. */
function SettingsButton() {
  const label = "Corkboard settings: this machine's, for every project"
  return (
    <button
      className="icon-button settings-button"
      title={label}
      aria-label={label}
      onClick={() => void actions.openSettings('general')}
    >
      <Icon name="gear" />
    </button>
  )
}

/** Folds the side panel to its rail, and back; the choice is remembered with the layout. */
function FoldButton({ collapsed }: { collapsed: boolean }) {
  const label = collapsed ? 'Expand the side panel' : 'Collapse the side panel'
  return (
    <button
      className="icon-button fold-button"
      title={label}
      aria-label={label}
      aria-expanded={!collapsed}
      onClick={() => useStore.setState({ sidebarCollapsed: !collapsed })}
    >
      <Icon name="sidebar" />
    </button>
  )
}

const time = (at?: number) => (at ? new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '')

function syncText(sync: SyncStatus): string {
  switch (sync.state) {
    case 'idle':
      return 'Not synced yet'
    case 'local':
      return 'No remote: this machine only'
    case 'syncing':
      return 'Syncing…'
    case 'synced':
      return `Synced ${time(sync.at)}${sync.pulled ? ` · ${sync.pulled} in` : ''}`
    case 'offline':
      return `Offline${sync.at ? ` · synced ${time(sync.at)}` : ''}`
    case 'conflict':
      return 'Sync stopped: conflict'
  }
}

/**
 * A project: one board repo, its sync state, and its boards below it. The row is the way in to its
 * main board, so that board's own row isn't repeated: its child boards and the project's other
 * top-level boards are listed under the project, and only the arrow folds them.
 */
function ProjectRow({ project }: { project: ProjectNode }) {
  const folded = useStore(s => s.foldedProjects.includes(project.id))
  const lastCommit = useStore(s => (s.lastCommit?.projectId === project.id ? s.lastCommit : null))
  const declined = useStore(s => s.noGuide.includes(project.id))
  const active = useStore(s => !!project.mainBoard && s.activeTab === project.mainBoard)
  const open = useStore(s => s.tabs.some(t => t.path === project.mainBoard))
  const boardOrder = useStore(s => s.config?.order?.boards)
  const drag = useReorderable(project.id)
  const main = project.boards.find(b => b.path === project.mainBoard)
  // One sibling list, in this machine's order: the main board's children and the other top-level
  // boards, the archived ones left to their own row.
  const listed = inOrder(live(sideBoards(project.boards, project.mainBoard)), b => b.path, boardOrder)
  const archived = flatten(project.boards).filter(b => b.archivedSelf)
  const offer = !project.guide && !declined
  const tip = [
    main ? `Opens ${main.title} (${main.key}), the main board` : undefined,
    project.root,
    project.codeRepo ? `Code folder: ${project.codeRepo}` : 'No code folder set on this machine',
    syncText(project.sync),
    project.sync.message,
    ...(project.sync.renumbered ?? []).map(renumberText),
    lastCommit ? `Last commit ${time(lastCommit.at)}: ${lastCommit.summary}` : undefined,
  ]
    .filter(Boolean)
    .join('\n')
  const toggle = () =>
    useStore.setState(s => ({
      foldedProjects: folded ? s.foldedProjects.filter(p => p !== project.id) : [...s.foldedProjects, project.id],
    }))

  return (
    <div
      role="treeitem"
      aria-expanded={!folded}
      className={`project${drag.dragging ? ' dragging' : ''}`}
      data-project={project.id}
      ref={drag.ref}
      style={drag.style}
    >
      <div
        className={`project-row sync-${project.sync.state}${active ? ' active' : ''}${open ? ' open' : ''}`}
        title={tip}
        onClick={() => main && void actions.openBoard(main.path)}
        onContextMenu={e => openContextMenu(e, projectMenu(project))}
      >
        {drag.handle}
        <Twisty open={!folded} hidden={!listed.length && !archived.length && !offer && !!main} onToggle={toggle} />
        <ProjectMark project={project} title={project.icon ? undefined : `Colours: ${project.theme?.name ?? 'custom'}`} />
        <span className="project-name">{project.name}</span>
        <span className="dot" aria-label={syncText(project.sync)} />
        <button
          className="icon-button small"
          aria-label={`${project.name} actions`}
          onClick={e => {
            e.stopPropagation()
            openContextMenu(e, projectMenu(project))
          }}
        >
          ⋯
        </button>
      </div>
      {!!project.sync.renumbered?.length && <RenumberNotice project={project} />}
      {!folded && (
        <div role="group">
          <SessionList project={project.id} />
          <BoardList nodes={listed} depth={1} />
          {archived.length > 0 && <ArchivedBoards project={project} boards={archived} />}
          {/* A project added now always has its main board: only a repo emptied by hand, or made
              by an older build, has none and needs this way in. */}
          {!project.boards.length && (
            <button
              className="link empty-project"
              onClick={() => actions.setModal({ kind: 'newBoard', parent: `${project.id}:` })}
            >
              + New board
            </button>
          )}
          {offer && <GuideOffer project={project} />}
        </div>
      )}
    </div>
  )
}

/**
 * A project's sessions, in the order they were opened: the side panel is where sessions are
 * listed, since they have no tabs. A click brings one to the front of the main area.
 */
function SessionList({ project }: { project: string }) {
  const all = useStore(s => s.terminals)
  const sessions = useMemo(() => all.filter(t => sessionProject(t) === project), [all, project])
  return (
    <>
      {sessions.map(info => (
        <SessionRow key={info.id} info={info} />
      ))}
    </>
  )
}

/**
 * The sessions of no project here (a shell opened from no board, `claude update`, or one whose
 * project was removed), after the projects.
 */
function OtherSessions({ projects }: { projects: ProjectNode[] }) {
  const all = useStore(s => s.terminals)
  const sessions = useMemo(() => {
    const known = new Set(projects.map(p => p.id))
    return all.filter(t => !known.has(sessionProject(t) ?? ''))
  }, [all, projects])
  if (!sessions.length) return null
  return (
    <div role="treeitem" className="other-sessions" aria-expanded>
      <div className="other-sessions-head">
        Other sessions
      </div>
      <div role="group">
        {sessions.map(info => (
          <SessionRow key={info.id} info={info} />
        ))}
      </div>
    </div>
  )
}

function SessionRow({ info }: { info: PtyInfo }) {
  const status = useStore(s => s.terminalStatus[info.id])
  const exitCode = useStore(s => s.exited[info.id])
  const attention = useStore(s => s.attention.includes(info.id))
  const front = useStore(s => sessionInFront(s) === info.id)
  const away = useStore(s => s.poppedOut.includes(info.id))
  const state = sessionState(status, exitCode, attention)
  const kind = sessionKind(info)
  const menu = (e: { clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }) =>
    openContextMenu(e, sessionMenu(info))
  return (
    <div
      role="treeitem"
      className={`session-row${front ? ' active' : ''}${exitCode !== undefined ? ' exited' : ''}${state.kind === 'finished' || state.attention ? ' attention' : ''}${away ? ' away' : ''}`}
      data-session={info.id}
      title={[info.title, kind?.label, state.label, info.worktree ?? info.cwd].filter(Boolean).join('\n')}
      onClick={() => actions.showSession(info.id)}
      // A middle click ends it, as one did a terminal's tab. Otherwise the press would start
      // autoscroll, and the release on Linux would paste the selection.
      onMouseDown={e => e.button === 1 && e.preventDefault()}
      onMouseUp={e => e.button === 1 && e.preventDefault()}
      onAuxClick={e => {
        if (e.button !== 1) return
        e.preventDefault()
        void actions.requestCloseTerminal(info.id)
      }}
      onContextMenu={menu}
    >
      <i className={`term-status ${state.kind}${state.attention ? ' attention' : ''}`} role="img" aria-label={state.label} />
      {kind && (
        <i className={`term-kind ${info.kind}`} role="img" aria-label={kind.label}>
          {kind.glyph}
        </i>
      )}
      <span className="term-title">{info.title}</span>
      <button
        className="icon-button small"
        aria-label="Session menu"
        onClick={e => {
          e.stopPropagation()
          menu(e)
        }}
      >
        ⋯
      </button>
    </div>
  )
}

/** The boards of a sibling list that aren't archived: an archived one has the *Archived boards* row. */
const live = (nodes: BoardNode[]) => nodes.filter(n => !n.archived)

/**
 * A project's archived boards, folded under one row at the end of its boards: each opens in the
 * table view (the only view an archived board has) and its menu restores it. A child board
 * archived along with its parent isn't listed: it comes back with the parent. Kept minimal on
 * purpose; the side panel's redesign is to replace it.
 */
function ArchivedBoards({ project, boards }: { project: ProjectNode; boards: BoardNode[] }) {
  const key = `${project.id}:#archived`
  const expanded = useStore(s => s.expanded.includes(key))
  const activeTab = useStore(s => s.activeTab)
  const label = (node: BoardNode) => {
    // Its path under the project, by the boards' titles: where it would come back.
    const parts = node.path.slice(node.path.indexOf(':') + 1).split('/')
    const at = (i: number) => flatten(project.boards).find(b => b.path === `${project.id}:${parts.slice(0, i + 1).join('/')}`)
    return parts.map((p, i) => at(i)?.title ?? p).join(' / ')
  }
  return (
    <div role="treeitem" aria-expanded={expanded} className="archived-boards">
      <div
        className="tree-row archived-row"
        style={{ paddingLeft: 8 + 14 }}
        onClick={() => actions.toggleExpanded(key)}
        title="Archived boards keep their folder, key and cards; open one to see it in the table view"
      >
        <Twisty open={expanded} onToggle={() => actions.toggleExpanded(key)} />
        <span className="tree-title">Archived boards ({boards.length})</span>
      </div>
      {expanded && (
        <div role="group">
          {boards.map(node => (
            <div
              key={node.path}
              role="treeitem"
              className={`tree-row archived-board${activeTab === node.path ? ' active' : ''}`}
              style={{ paddingLeft: 8 + 2 * 14 }}
              onClick={() => void actions.openBoard(node.path, 'table')}
              onContextMenu={e => openContextMenu(e, archivedBoardMenu(node))}
              title={`${node.path.slice(node.path.indexOf(':') + 1)} (${node.key})`}
            >
              <span className="tree-icon">▦</span>
              <span className="tree-title">{label(node)}</span>
              <span className="tree-count">{node.cardCount}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function archivedBoardMenu(node: BoardNode): MenuItem[] {
  return [
    { label: 'Open table', onSelect: () => void actions.openBoard(node.path, 'table') },
    { label: 'Copy key', hint: node.key, onSelect: () => actions.copy(node.key) },
    'separator',
    { label: 'Restore', onSelect: () => void actions.archiveBoard(node.path, false) },
  ]
}

const renumberText = (r: Renumber) => `${r.from}, made here, is now ${r.to}: another machine had made a card under ${r.from} too.`

/**
 * A sync found a card made here under an id the remote had given another card meanwhile, and
 * renumbered this one. Said where it can't be missed, whether the project is folded or not, until
 * read: whatever was written here before the sync may still name the old id.
 */
function RenumberNotice({ project }: { project: ProjectNode }) {
  const renumbered = project.sync.renumbered ?? []
  // One session per board, in the board's code repo: nearly always the one.
  const untangle = async () => {
    const boards = [...new Set(renumbered.map(r => r.board))]
    for (const board of boards) {
      const ids = renumbered.filter(r => r.board === board).map(r => r.to)
      if (!(await untangleCards(`${project.id}:${board}`, ids))) return
    }
    actions.dismissRenumbered(project.id)
  }
  return (
    <div className="guide-offer renumber-notice" role="status">
      {renumbered.map(r => (
        <div key={`${r.from}-${r.to}`}>{renumberText(r)}</div>
      ))}
      <span className="guide-offer-actions">
        <button
          className="link"
          title="A Claude session in a terminal finds what still names the old id (descriptions, links, commits' Card: trailers) and fixes what means the renumbered card"
          onClick={() => void untangle()}
        >
          Untangle references
        </button>
        <button className="link muted" onClick={() => actions.dismissRenumbered(project.id)}>
          Got it
        </button>
      </span>
    </div>
  )
}

/**
 * A board repo made before the app wrote a CLAUDE.md (or by hand) has none, and the prompts then
 * say nothing about the card format. The app adds files to a repo only when asked: it offers, once
 * per project; the project's menu keeps the offer after a "No".
 */
function GuideOffer({ project }: { project: ProjectNode }) {
  const decline = () => useStore.setState(s => ({ noGuide: [...s.noGuide, project.id] }))
  return (
    <div
      className="guide-offer"
      title={`A CLAUDE.md in ${project.root} tells the Claude sessions started for its cards (and anyone editing them by hand) how a card file is written.`}
    >
      <span>No CLAUDE.md describes the card format to Claude sessions.</span>
      <span className="guide-offer-actions">
        <button className="link" onClick={() => void actions.addGuide(project.id)}>
          Add one
        </button>
        <button className="link muted" onClick={decline}>
          No thanks
        </button>
      </span>
    </div>
  )
}

function projectMenu(project: ProjectNode): MenuItem[] {
  const main = project.boards.find(b => b.path === project.mainBoard)
  return [
    { heading: project.name },
    ...(main ? [{ label: 'Main board', hint: main.title, items: boardMenu(main) }] : []),
    { label: 'New board…', onSelect: () => actions.setModal({ kind: 'newBoard', parent: `${project.id}:` }) },
    {
      label: 'New terminal',
      hint: 'a shell in the code repo',
      // The code repo of the board in the project's tab, else the main board's.
      onSelect: () => void actions.newTerminal(projectTab(useStore.getState().tabs, project.id)?.path ?? project.mainBoard),
    },
    {
      label: 'Sync now',
      hint: syncText(project.sync),
      disabled: project.sync.state === 'local',
      onSelect: () => void actions.syncNow(project.id),
    },
    {
      label: 'Project settings…',
      hint: 'name, main board, colours',
      onSelect: () => void actions.openSettings('project', { project: project.id }),
    },
    { label: 'Open the board repo folder', onSelect: () => api.shell.openPath(project.root) },
    ...(!project.guide
      ? [{ label: 'Add a CLAUDE.md', hint: 'the card format, for Claude', onSelect: () => void actions.addGuide(project.id) }]
      : project.agentsGuide
        ? []
        : [{ label: 'Add an AGENTS.md', hint: 'points other agents to CLAUDE.md', onSelect: () => void actions.addGuide(project.id) }]),
    'separator',
    {
      label: 'Remove from Corkboard…',
      danger: true,
      onSelect: async () => {
        const ok = await actions.confirm(
          `Remove “${project.name}” from Corkboard?`,
          `Only from this app's list on this machine: the board repo at ${project.root} stays as it is, and you can add it again.`,
          'Remove project',
        )
        if (ok) await actions.removeProject(project.id)
      },
    },
  ]
}

function boardMenu(node: BoardNode): MenuItem[] {
  const projects = useStore.getState().projects
  const here = projectIdOf(node.path)
  const others = projects.filter(p => p.id !== here)
  // The main board stays while it is the main one: the project opens there.
  const main = projects.find(p => p.id === here)?.mainBoard === node.path
  const mainHint = 'the main board: pick another first'
  return [
    { label: 'Open', onSelect: () => void actions.openBoard(node.path) },
    { label: 'Open map', onSelect: () => void actions.openBoard(node.path, 'map') },
    { label: 'Open table', onSelect: () => void actions.openBoard(node.path, 'table') },
    'separator',
    {
      label: 'Discuss / triage',
      hint: 'no implementing',
      disabled: !node.cardCount,
      items: discussPlaces(node.path, (mode, agent) => () => void discussBoard(node.path, mode, agent)),
    },
    'separator',
    { label: 'New board inside…', onSelect: () => actions.setModal({ kind: 'newBoard', parent: node.path }) },
    { label: 'Board settings…', onSelect: () => void actions.openSettings('board', { board: node.path }) },
    { label: 'Open a terminal here', hint: 'its code repo', onSelect: () => void actions.newTerminal(node.path) },
    { label: 'Copy key', hint: node.key, onSelect: () => actions.copy(node.key) },
    {
      label: 'Move to project',
      hint: main ? mainHint : undefined,
      disabled: !others.length || main,
      items: others.map(p => ({
        label: p.name,
        onSelect: async () => {
          const ok = await actions.confirm(
            `Move “${node.title}” to ${p.name}?`,
            `The board folder${node.children.length ? ' and its child boards' : ''} moves to the top of ${p.name}'s board repo, cards and ids as they are. It is committed out of this repo and into that one.`,
            'Move board',
          )
          if (!ok) return
          try {
            const key = await api.boards.moveToProject(node.path, p.id)
            actions.closeTab(node.path)
            await actions.refreshTree()
            await actions.openBoard(key)
          } catch (error) {
            actions.toast((error as Error).message, 'error')
          }
        },
      })),
    },
    'separator',
    {
      label: 'Archive board…',
      hint: main ? mainHint : undefined,
      disabled: main,
      onSelect: () => void archiveBoard(node),
    },
    {
      label: 'Delete board…',
      hint: main ? mainHint : undefined,
      danger: true,
      disabled: main,
      onSelect: () => void deleteBoard(node),
    },
  ]
}

async function archiveBoard(node: BoardNode) {
  const children = node.children.length ? ' Its child boards go with it.' : ''
  const ok = await actions.confirm(
    `Archive “${node.title}”?`,
    `It leaves the side panel and the menus; its folder, its key and its cards stay in the board repo as they are.${children} Archived boards, under the project, opens it in the table view and restores it.`,
    'Archive board',
  )
  if (ok) await actions.archiveBoard(node.path, true)
}

async function deleteBoard(node: BoardNode) {
  if (node.cardCount || node.children.length) {
    // A board with cards asks for its name to be typed (in the modal).
    actions.setModal({ kind: 'deleteBoard', path: node.path })
    return
  }
  const ok = await actions.confirm(`Delete “${node.title}”?`, 'Its folder is removed from the board repo.', 'Delete')
  if (!ok) return
  try {
    await api.boards.remove(node.path)
    actions.closeTab(node.path)
  } catch (error) {
    actions.toast((error as Error).message, 'error')
  }
}

function TreeNode({ node, depth }: { node: BoardNode; depth: number }) {
  const expanded = useStore(s => s.expanded.includes(node.path))
  const active = useStore(s => s.activeTab === node.path)
  const open = useStore(s => s.tabs.some(t => t.path === node.path))
  const boardOrder = useStore(s => s.config?.order?.boards)
  const drag = useReorderable(node.path)
  const children = live(node.children)
  const hasChildren = children.length > 0
  const isFolder = node.listCount === 0 && hasChildren

  return (
    <div
      role="treeitem"
      aria-expanded={hasChildren ? expanded : undefined}
      className={drag.dragging ? 'dragging' : undefined}
      ref={drag.ref}
      style={drag.style}
    >
      <div
        className={`tree-row${active ? ' active' : ''}${open ? ' open' : ''}`}
        style={{ paddingLeft: 8 + depth * 14 }}
        onClick={() => void actions.openBoard(node.path)}
        onContextMenu={e => openContextMenu(e, boardMenu(node))}
        title={`${node.path.slice(node.path.indexOf(':') + 1)} (${node.key})`}
      >
        {drag.handle}
        <Twisty open={expanded} hidden={!hasChildren} onToggle={() => actions.toggleExpanded(node.path)} />
        <span className="tree-icon">{isFolder ? '▤' : '▦'}</span>
        <span className="tree-title">{node.title}</span>
        <span className="tree-count">{node.cardCount}</span>
      </div>
      {hasChildren && expanded && (
        <div role="group">
          <BoardList nodes={inOrder(children, b => b.path, boardOrder)} depth={depth + 1} />
        </div>
      )}
    </div>
  )
}

/** Sibling boards, in the order they are given, reordered by their handles. */
function BoardList({ nodes, depth }: { nodes: BoardNode[]; depth: number }) {
  return (
    <Reorder ids={nodes.map(n => n.path)} onReorder={ids => void actions.reorder('boards', ids)}>
      {nodes.map(node => (
        <TreeNode key={node.path} node={node} depth={depth} />
      ))}
    </Reorder>
  )
}

/**
 * One sibling list of the side panel, reordered by its rows' handles. Each list is a drag context
 * of its own, so a board only lands among its siblings (moving it elsewhere is *Move to project*)
 * and a project among the projects.
 */
function Reorder({ ids, onReorder, children }: { ids: string[]; onReorder: (ids: string[]) => void; children: ReactNode }) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }))
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const from = ids.indexOf(String(active.id))
    const to = over ? ids.indexOf(String(over.id)) : -1
    if (from >= 0 && to >= 0 && from !== to) onReorder(arrayMove(ids, from, to))
  }
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        {children}
      </SortableContext>
    </DndContext>
  )
}

/**
 * A row of a `Reorder` list: its node's ref and style (moved up and down only), and its ⣿ handle,
 * the only place a drag starts, so a click on the row still opens it and the arrow still folds.
 */
function useReorderable(id: string) {
  const { setNodeRef, setActivatorNodeRef, listeners, attributes, transform, transition, isDragging } = useSortable({ id })
  const style: CSSProperties = {
    transform: CSS.Translate.toString(transform && { ...transform, x: 0 }),
    transition,
    position: 'relative',
    zIndex: isDragging ? 2 : undefined,
  }
  const handle = (
    <span
      className="drag-handle"
      ref={setActivatorNodeRef}
      {...attributes}
      {...listeners}
      aria-label="Drag to reorder"
      title="Drag to reorder"
      onClick={e => e.stopPropagation()}
    >
      ⣿
    </span>
  )
  return { ref: setNodeRef, style, handle, dragging: isDragging }
}

/** The arrow that folds a project or a board's children, and nothing else: a click on it stays on it. */
function Twisty({ open, hidden, onToggle }: { open: boolean; hidden?: boolean; onToggle: () => void }) {
  return (
    <button
      className={`twisty${open ? ' open' : ''}${hidden ? ' hidden' : ''}`}
      aria-label={open ? 'Collapse' : 'Expand'}
      aria-expanded={open}
      tabIndex={hidden ? -1 : undefined}
      onClick={e => {
        e.stopPropagation()
        onToggle()
      }}
    >
      <Icon name="chevron-right" />
    </button>
  )
}

/** What the line says about an update, and what its button does. */
function updateText(u: UpdateStatus): { text: string; tip: string; button?: { label: string; tip: string; run: () => void } } {
  const notes = u.page ? '\nClick for the release notes.' : ''
  const check = { label: 'Check', tip: 'Looks for a newer release now', run: () => void api.updates.check() }
  switch (u.state) {
    case 'off':
      return { text: `Corkboard ${u.current}`, tip: `Updates are off: ${u.message ?? 'not this copy'}.` }
    case 'checking':
      return { text: `Corkboard ${u.current} · checking…`, tip: `Looking for a newer release.${notes}` }
    case 'current':
      return { text: `Corkboard ${u.current} · up to date`, tip: `No newer release.${notes}`, button: check }
    case 'available':
      return {
        text: `Corkboard ${u.version} is out`,
        tip: `You run ${u.current}.${notes}`,
        button: {
          label: 'Download',
          tip: "Opens the release page. The portable exe can't update itself; the installer can.",
          run: () => u.page && api.shell.openExternal(u.page),
        },
      }
    case 'downloading':
      return { text: `Corkboard ${u.version} · downloading ${u.percent ?? 0}%`, tip: `You run ${u.current}.${notes}` }
    case 'ready':
      return {
        text: `Corkboard ${u.version} is ready`,
        tip: `You run ${u.current}; ${u.version} installs at the next quit, or now.${notes}`,
        button: { label: 'Restart to update', tip: 'Installs it and starts Corkboard again', run: () => void actions.restartToUpdate() },
      }
    case 'installing':
      return { text: `Installing Corkboard ${u.version}…`, tip: 'Committing and pushing the boards first.' }
    case 'error':
      return { text: `Corkboard ${u.current} · update check failed`, tip: `${u.message ?? 'The update check failed.'}${notes}`, button: check }
  }
}

/** Corkboard's own version, and its updates; the version opens its release notes. */
function UpdateLine() {
  const update = useStore(s => s.update)
  if (!update) return null
  const { text, tip, button } = updateText(update)
  return (
    <div className={`foot-line update-line update-${update.state}`} title={tip}>
      {update.page ? (
        <button className="link foot-text" onClick={() => update.page && api.shell.openExternal(update.page)}>
          {text}
        </button>
      ) : (
        <span className="foot-text">{text}</span>
      )}
      {button && (
        <button className="foot-button" title={button.tip} onClick={button.run}>
          {button.label}
        </button>
      )}
    </div>
  )
}

/** The Claude Code the terminals run, and a button that updates it in a terminal tab. */
function ClaudeLine() {
  const claude = useStore(s => s.claude)
  return (
    <div className="foot-line" title={claude?.path ?? claude?.error}>
      <span className="foot-text">
        {claude ? (claude.version ? `Claude Code ${claude.version}` : 'Claude Code not found') : 'Claude Code…'}
      </span>
      <button className="foot-button" onClick={() => void actions.updateClaude()} title="Runs `claude update` in a terminal tab">
        Update
      </button>
    </div>
  )
}

function ResizeHandle() {
  return (
    <div
      className="resize-x"
      onPointerDown={e => {
        const startX = e.clientX
        const start = useStore.getState().sidebarWidth
        const move = (ev: PointerEvent) =>
          useStore.setState({ sidebarWidth: Math.min(480, Math.max(180, start + ev.clientX - startX)) })
        const up = () => {
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', up)
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', up)
      }}
    />
  )
}
