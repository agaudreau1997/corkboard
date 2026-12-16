// The file tree beside a Files view's editor (FilesView.tsx): the folder's files as folders to open
// and shut, as VS Code's explorer shows them, for finding a file by where it is rather than by its
// name (Ctrl+P). The files are the same `git ls-files` list the picker matches, so the ignored ones
// are left out here too, and a folder is only one that holds a file git lists.
//
// The list is read again when the tree shows, when the window comes back into focus, every few
// seconds while the window has it (the agent adds and removes files as it works, and a list of a
// repo's files is quick to make), and on its refresh button. Which folders are open is kept per
// view and root in the store (`FileView.folders`), so it stays across views and tabs; the file
// shown in the editor has its folders opened and is lit.

import { useEffect, useMemo, useRef, useState } from 'react'
import { type FileRoot, fileTree, foldersOf, type TreeRow, treeRows } from '@shared/files'
import { canMention, listedFiles, listFiles, mentionInPrompt, openFile, openFolders, setFolders, shutFolders } from '../files'
import { actions, errorText, type FileRef, useStore } from '../state'
import { openContextMenu } from './ContextMenu'
import { Icon } from './Icon'

/** How often the list is read again while the window has the focus. */
const RELIST_MS = 4000

/** The files of a root, read now and again: null until the first list comes. */
function useListing(dir: string): { list: string[] | null; error?: string; relist: () => void } {
  const [got, setGot] = useState<{ dir: string; list: string[]; error?: string }>()
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const known = listedFiles(dir)
    if (known) setGot(g => (g?.dir === dir && same(g.list, known) ? g : { dir, list: known }))
    let live = true
    listFiles(dir).then(
      list => live && setGot(g => (g?.dir === dir && !g.error && same(g.list, list) ? g : { dir, list })),
      error => live && setGot({ dir, list: [], error: errorText(error) }),
    )
    return () => {
      live = false
    }
  }, [dir, tick])
  useEffect(() => {
    const again = () => setTick(t => t + 1)
    const timer = setInterval(() => document.hasFocus() && !document.hidden && again(), RELIST_MS)
    window.addEventListener('focus', again)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', again)
    }
  }, [])
  const shown = got?.dir === dir ? got : undefined
  return { list: shown?.list ?? null, error: shown?.error, relist: () => setTick(t => t + 1) }
}

function same(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i])
}

export function FileTree({ owner, root, active }: { owner: string; root: FileRoot; active: FileRef | undefined }) {
  const { list, error, relist } = useListing(root.dir)
  const tree = useMemo(() => (list ? fileTree(list) : null), [list])
  const opened = useStore(s => openFolders(s.fileViews[owner], root.dir))
  const rows = useMemo(() => (tree ? treeRows(tree, new Set(opened)) : []), [tree, opened])
  const width = useStore(s => s.filesTreeWidth)
  const [focus, setFocus] = useState<string>()
  const body = useRef<HTMLDivElement>(null)
  const lit = active?.dir === root.dir ? active.file : undefined

  // The file shown in the editor: its folders opened, and it scrolled into sight.
  useEffect(() => {
    if (!lit) return
    setFolders(owner, root.dir, foldersOf(lit), true)
    setFocus(lit)
  }, [lit, owner, root.dir])
  useEffect(() => {
    if (!lit) return
    requestAnimationFrame(() => body.current?.querySelector('.tree-row.lit')?.scrollIntoView({ block: 'nearest' }))
  }, [lit, rows.length])

  const open = (path: string) => void openFile(owner, { dir: root.dir, file: path })
  const toggle = (row: TreeRow & { kind: 'folder' }) => setFolders(owner, root.dir, [row.path], !row.open)
  const at = Math.max(
    0,
    rows.findIndex(r => r.path === focus),
  )
  const current = rows[at]

  const menu = (row: TreeRow) => {
    const ref = { dir: root.dir, file: row.path }
    const full = `${root.dir.replace(/[\\/]+$/, '')}/${row.path}`
    return [
      ...(row.kind === 'file'
        ? [
            { label: 'Open', onSelect: () => open(row.path) },
            ...(canMention(owner) ? [{ label: 'Mention in the prompt', onSelect: () => mentionInPrompt(owner, ref) }] : []),
            'separator' as const,
          ]
        : []),
      { label: 'Copy the path', onSelect: () => actions.copy(row.path) },
      { label: 'Copy the full path', onSelect: () => actions.copy(full) },
    ]
  }

  const onKey = (e: React.KeyboardEvent) => {
    if (!current) return
    const go = (i: number) => {
      const row = rows[Math.max(0, Math.min(rows.length - 1, i))]
      if (!row) return
      setFocus(row.path)
      body.current?.querySelector(`[data-path="${CSS.escape(row.path)}"]`)?.scrollIntoView({ block: 'nearest' })
    }
    if (e.key === 'ArrowDown') go(at + 1)
    else if (e.key === 'ArrowUp') go(at - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(rows.length - 1)
    else if (e.key === 'ArrowRight' && current.kind === 'folder') {
      if (!current.open) toggle(current)
      else go(at + 1)
    } else if (e.key === 'ArrowLeft') {
      if (current.kind === 'folder' && current.open) toggle(current)
      else {
        const parent = foldersOf(current.path).pop()
        if (parent) go(rows.findIndex(r => r.path === parent))
      }
    } else if (e.key === 'Enter' || e.key === ' ') {
      if (current.kind === 'folder') toggle(current)
      else open(current.path)
    } else return
    e.preventDefault()
  }

  return (
    <nav className="files-tree" style={{ width }} aria-label={`Files of ${root.name}`}>
      <div className="tree-head">
        <span className="tree-root" title={root.dir}>
          {root.name}
        </span>
        <button className="tree-tool" title="Reads the files again" aria-label="Refresh the tree" onClick={relist}>
          <Icon name="refresh" />
        </button>
        <button className="tree-tool" title="Shuts every folder" aria-label="Collapse the folders" disabled={!opened.length} onClick={() => shutFolders(owner, root.dir)}>
          <Icon name="chevron-up" />
        </button>
      </div>
      <div className="tree-body" role="tree" aria-label="Files" tabIndex={0} ref={body} onKeyDown={onKey} aria-activedescendant={current ? `tree-${at}` : undefined}>
        {rows.map((row, i) => (
          <div
            key={row.path}
            id={`tree-${i}`}
            role="treeitem"
            aria-level={row.depth + 1}
            aria-expanded={row.kind === 'folder' ? row.open : undefined}
            aria-selected={row.path === lit}
            data-path={row.path}
            className={`tree-row ${row.kind}${row.path === lit ? ' lit' : ''}${i === at && row.path === focus ? ' focus' : ''}`}
            style={{ paddingLeft: 6 + row.depth * 12 }}
            title={row.path}
            onClick={() => {
              setFocus(row.path)
              if (row.kind === 'folder') toggle(row)
              else open(row.path)
            }}
            onContextMenu={e => {
              setFocus(row.path)
              openContextMenu(e, menu(row))
            }}
          >
            <span className="tree-twist" aria-hidden>
              {row.kind === 'folder' && <Icon name={row.open ? 'chevron-down' : 'chevron-right'} />}
            </span>
            {row.kind === 'file' && <Icon name="file" className="tree-icon" />}
            <span className="tree-name">{row.name}</span>
          </div>
        ))}
        {list === null ? <p className="tree-none">Listing the files…</p> : error ? <p className="tree-none">{error}</p> : !rows.length && <p className="tree-none">No files.</p>}
      </div>
      <TreeResize />
    </nav>
  )
}

function TreeResize() {
  return (
    <div
      className="resize-x"
      onPointerDown={e => {
        const startX = e.clientX
        const start = useStore.getState().filesTreeWidth
        const move = (ev: PointerEvent) => useStore.setState({ filesTreeWidth: Math.min(600, Math.max(140, start + ev.clientX - startX)) })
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
