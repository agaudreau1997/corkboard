// The files open in the window's Files views (FilesView.tsx), and everything done to them that is not
// drawing: opening one (for a session, or in its project's Files tab), saving, the agent's writes
// read back in, and the questions asked before unsaved edits are lost.
//
// A file's text is a Monaco model, a buffer, shared by every view that has the file open (two
// sessions in one checkout edit the same file, so they see the same edits). The store holds which
// files each view has open and which buffers are unsaved or in conflict; a buffer goes when no view
// has its file open any more.
//
// The agent edits the same files. Each open file is watched (main's OpenFilesWatch): a file that
// changed on disk is read again, and a buffer with no unsaved edits takes the new text (an undo
// step, so it can be undone), or closes if the file went; one with unsaved edits keeps them and is
// marked in conflict, for the view to ask: keep mine, take theirs, or see the two side by side. What the buffer itself saved
// comes back as a change too, and is recognised by its text.

import { agentOf } from '@shared/agents'
import { hasConversation } from '@shared/conversation'
import { baseName, type FileContent, type FileRoot, isImageFile, mention } from '@shared/files'
import { pasteText } from '@shared/ptyinput'
import { projectTab } from '@shared/tabs'
import { addToDraft } from './drafts'
import type { Monaco } from './monaco'
import { actions, api, endingChecks, errorText, type FileRef, type FileView, POPOUT, projectIdOf, sessionInFront, type State, useStore } from './state'

const set = useStore.setState
const get = useStore.getState

type Model = ReturnType<Monaco['editor']['createModel']>

/** An open file's text in the editor, and the text it was last saved (or read) with. */
export type Buffer = {
  ref: FileRef
  model: Model
  saved: string
  /** The model's version when it matched `saved`: any other is unsaved. */
  savedVersion: number
  /** The file's text on disk when it changed under unsaved edits (null: it was deleted). */
  theirs?: string | null
}

const buffers = new Map<string, Buffer>()
/** The line a file is to be shown at when it next comes up (a search result opened). */
const reveals = new Map<string, number>()

let monacoLoad: Promise<Monaco> | undefined
/** Monaco, loaded on first use. */
export function loadMonaco(): Promise<Monaco> {
  monacoLoad ??= import('./monaco').then(m => m.monaco)
  return monacoLoad
}

export const fileKey = (ref: FileRef) => `${ref.dir}\0${ref.file}`
export const sameRef = (a: FileRef, b: FileRef) => a.dir === b.dir && a.file === b.file

/** A Files view's owner: a session (its terminal's id) or a project's Files tab. */
export const sessionOwner = (id: string) => `session:${id}`
export const projectOwner = (id: string) => `project:${id}`
export function parseOwner(owner: string): { session: string } | { project: string } {
  const at = owner.indexOf(':')
  const id = owner.slice(at + 1)
  return owner.startsWith('session:') ? { session: id } : { project: id }
}

/** The board whose code repos a project's Files tab shows: the one in its tab, else its main board. */
export function filesBoardOf(s: Pick<State, 'tabs' | 'projects'>, projectId: string): string | undefined {
  return projectTab(s.tabs, projectId)?.path ?? s.projects.find(p => p.id === projectId)?.mainBoard
}

/** The folders a Files view opens, from main (which only lets a window reach those). */
export async function rootsOf(owner: string): Promise<FileRoot[]> {
  const o = parseOwner(owner)
  if ('session' in o) return api.files.roots({ session: o.session })
  const board = filesBoardOf(get(), o.project)
  return board ? api.files.roots({ board }) : []
}

/** Whether a session has a Files view: an agent's session in a folder here (not a shell, a run or a cloud one). */
export function sessionHasFiles(info: { kind: string }): boolean {
  return info.kind !== 'shell' && info.kind !== 'run' && info.kind !== 'cloud'
}

export function bufferOf(ref: FileRef): Buffer | undefined {
  return buffers.get(fileKey(ref))
}

export function isUnsaved(buffer: Buffer): boolean {
  return buffer.model.getAlternativeVersionId() !== buffer.savedVersion
}

function mark(key: string, list: 'unsaved' | 'fileConflicts', on: boolean) {
  const now = get()[list]
  if (now.includes(key) === on) return
  set({ [list]: on ? [...now, key] : now.filter(k => k !== key) } as Partial<State>)
}

/**
 * The buffer of a file, read from disk when it has none yet; or what the file is when the editor
 * can't take it (an image, a binary or large file, one that is gone).
 */
export async function loadBuffer(ref: FileRef): Promise<{ buffer: Buffer } | { content: Exclude<FileContent, { kind: 'text' }> }> {
  const known = bufferOf(ref)
  if (known) return { buffer: known }
  const [content, monaco] = await Promise.all([api.files.read(ref.dir, ref.file), loadMonaco()])
  if (content.kind !== 'text') return { content }
  // Read twice at once (two views opening it): the first one made stays.
  const again = bufferOf(ref)
  if (again) return { buffer: again }
  const uri = monaco.Uri.file(`${ref.dir.replace(/\\/g, '/')}/${ref.file}`)
  monaco.editor.getModel(uri)?.dispose()
  const model = monaco.editor.createModel(content.text, undefined, uri)
  const buffer: Buffer = { ref, model, saved: model.getValue(), savedVersion: model.getAlternativeVersionId() }
  const key = fileKey(ref)
  model.onDidChangeContent(() => mark(key, 'unsaved', isUnsaved(buffer)))
  buffers.set(key, buffer)
  return { buffer }
}

/** Saves a buffer to its file. False (and a toast) when the write failed. */
export async function saveBuffer(buffer: Buffer): Promise<boolean> {
  const text = buffer.model.getValue()
  const version = buffer.model.getAlternativeVersionId()
  try {
    await api.files.write(buffer.ref.dir, buffer.ref.file, text)
  } catch (error) {
    actions.toast(`Couldn't save ${baseName(buffer.ref.file)}: ${errorText(error)}`, 'error')
    return false
  }
  buffer.saved = text
  buffer.savedVersion = version
  // Saving over the disk's version is the answer to a conflict: mine.
  buffer.theirs = undefined
  const key = fileKey(buffer.ref)
  mark(key, 'fileConflicts', false)
  mark(key, 'unsaved', isUnsaved(buffer))
  return true
}

/** Puts text into a buffer as one undoable edit, and takes it as saved. */
function replaceText(buffer: Buffer, text: string) {
  const model = buffer.model
  if (model.getValue() !== text) {
    model.pushStackElement()
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null)
    model.pushStackElement()
  }
  buffer.saved = model.getValue()
  buffer.savedVersion = model.getAlternativeVersionId()
  buffer.theirs = undefined
  const key = fileKey(buffer.ref)
  mark(key, 'fileConflicts', false)
  mark(key, 'unsaved', false)
}

/** A conflict answered with the disk's text: the edits go (an undo brings them back). */
export function takeTheirs(buffer: Buffer) {
  if (buffer.theirs === null) return
  replaceText(buffer, buffer.theirs ?? buffer.saved)
}

/** A conflict answered with the edits: they stay unsaved, and saving them writes over the disk's. */
export function keepMine(buffer: Buffer) {
  if (typeof buffer.theirs === 'string') buffer.saved = buffer.theirs
  buffer.theirs = undefined
  mark(fileKey(buffer.ref), 'fileConflicts', false)
}

/** A watched file changed on disk: its buffer follows, or keeps its edits and asks. */
async function changedOnDisk(dir: string, file: string) {
  const buffer = bufferOf({ dir, file })
  if (!buffer) return
  const content = await api.files.read(dir, file).catch(() => null)
  if (!content) return
  const theirs = content.kind === 'text' ? content.text : content.kind === 'missing' ? null : undefined
  // Turned binary or too large: left as it is in the editor.
  if (theirs === undefined) return
  const now = bufferOf({ dir, file })
  if (now !== buffer) return
  // What this window saved, read back.
  if (theirs !== null && theirs === buffer.saved) return
  if (theirs === null && buffer.theirs === null) return
  // Deleted with nothing unsaved in it (the agent removed it, a checkout): it closes everywhere.
  if (theirs === null && !isUnsaved(buffer)) {
    set(s => ({ fileViews: Object.fromEntries(Object.entries(s.fileViews).map(([o, v]) => [o, without(v, buffer.ref)])) }))
    return
  }
  if (isUnsaved(buffer) || theirs === null) {
    if (theirs !== null && theirs === buffer.model.getValue()) {
      // The disk caught up with the edits (the same change made there).
      replaceText(buffer, theirs)
      return
    }
    buffer.theirs = theirs
    mark(fileKey(buffer.ref), 'fileConflicts', true)
    return
  }
  replaceText(buffer, theirs)
}

const revealed = new Set<(ref: FileRef) => void>()

/** Hears a line asked for in a file, for an editor that shows it already. */
export function onReveal(hear: (ref: FileRef) => void): () => void {
  revealed.add(hear)
  return () => revealed.delete(hear)
}

/** The line to show a file at when it next comes up in a view (and forgets it). */
export function takeReveal(ref: FileRef): number | undefined {
  const line = reveals.get(fileKey(ref))
  reveals.delete(fileKey(ref))
  return line
}

/**
 * Opens a file in an owner's Files view and brings that view to the front: a session's view
 * switched to Files, or the project's Files tab. An image opens in the lightbox instead.
 */
export async function openFile(owner: string, ref: FileRef, line?: number): Promise<void> {
  if (isImageFile(ref.file)) {
    const content = await api.files.read(ref.dir, ref.file).catch(error => ({ kind: 'error' as const, error }))
    if (content.kind === 'image') set({ fileImage: content.url })
    else actions.toast(content.kind === 'large' ? `${baseName(ref.file)} is too large to show.` : `Couldn't open ${baseName(ref.file)}.`, 'error')
    return
  }
  if (line) reveals.set(fileKey(ref), line)
  if (line) queueMicrotask(() => revealed.forEach(hear => hear(ref)))
  set(s => {
    const view: FileView = s.fileViews[owner] ?? { root: ref.dir, open: [], active: 0 }
    const at = view.open.findIndex(r => sameRef(r, ref))
    const open = at >= 0 ? view.open : [...view.open, ref]
    return { fileViews: { ...s.fileViews, [owner]: { ...view, open, active: at >= 0 ? at : open.length - 1 } } }
  })
  showOwner(owner)
}

/** Brings an owner's Files view to the front. */
export function showOwner(owner: string) {
  const o = parseOwner(owner)
  if ('session' in o) {
    set(s => ({ sessionViews: { ...s.sessionViews, [o.session]: 'files' } }))
    if (!POPOUT) actions.showSession(o.session)
  } else showFilesTab(o.project, 'files')
}

/** A project's Files tab, opened if it wasn't, fills the main area: on `page`, else the one it was left on. */
export function showFilesTab(projectId: string, page?: 'files' | 'history') {
  set(s => ({
    filesTabs: s.filesTabs.includes(projectId) ? s.filesTabs : [...s.filesTabs, projectId],
    activeFiles: projectId,
    mode: 'files',
    ...(page ? { projectPages: { ...s.projectPages, [projectId]: page } } : {}),
  }))
}

/** Picks the folder a Files view opens files from (and its quick open lists). */
export function setRoot(owner: string, root: string) {
  set(s => ({ fileViews: { ...s.fileViews, [owner]: { ...(s.fileViews[owner] ?? { open: [], active: 0 }), root } } }))
}

/** Each folder's files as last listed: the picker and the tree open on them at once while they list again. */
const listed = new Map<string, string[]>()

export function listedFiles(dir: string): string[] | undefined {
  return listed.get(dir)
}

/** The files of a folder, as `git ls-files` lists them; kept for the next one to ask. */
export async function listFiles(dir: string): Promise<string[]> {
  const list = await api.files.list(dir)
  listed.set(dir, list)
  return list
}

const NO_FOLDERS: string[] = []

/** The folders open in a view's file tree, for a root (the same empty list each time, for a store selector). */
export function openFolders(view: FileView | undefined, root: string): string[] {
  return view?.folders?.[root] ?? NO_FOLDERS
}

/** Opens or shuts folders of a view's file tree: `paths` all opened (`open`), or all shut. */
export function setFolders(owner: string, root: string, paths: string[], open: boolean) {
  set(s => {
    const view: FileView = s.fileViews[owner] ?? { root, open: [], active: 0 }
    const now = openFolders(view, root)
    const next = open ? [...now, ...paths.filter(p => !now.includes(p))] : now.filter(p => !paths.includes(p))
    if (next.length === now.length && next.every((p, i) => p === now[i])) return s
    return { fileViews: { ...s.fileViews, [owner]: { ...view, folders: { ...view.folders, [root]: next } } } }
  })
}

/** Shuts every folder of a view's file tree, for a root. */
export function shutFolders(owner: string, root: string) {
  set(s => {
    const view = s.fileViews[owner]
    if (!view?.folders?.[root]?.length) return s
    return { fileViews: { ...s.fileViews, [owner]: { ...view, folders: { ...view.folders, [root]: [] } } } }
  })
}

export function showOpenFile(owner: string, index: number) {
  set(s => (s.fileViews[owner] ? { fileViews: { ...s.fileViews, [owner]: { ...s.fileViews[owner], active: index } } } : s))
}

/** The unsaved files open in these owners' views and in no other's: those a close would lose. */
export function unsavedOnlyIn(owners: string[], refs?: FileRef[]): Buffer[] {
  const views = get().fileViews
  const elsewhere = Object.entries(views)
    .filter(([o]) => !owners.includes(o))
    .flatMap(([, v]) => v.open)
  const mine = refs ?? owners.flatMap(o => views[o]?.open ?? [])
  const found = new Map<string, Buffer>()
  for (const ref of mine) {
    const buffer = bufferOf(ref)
    if (buffer && isUnsaved(buffer) && !elsewhere.some(r => sameRef(r, ref))) found.set(fileKey(ref), buffer)
  }
  return [...found.values()]
}

/** Asks before unsaved edits are lost: Save, Don't save, or Cancel (false). */
export async function askUnsaved(lost: Buffer[], what: string): Promise<boolean> {
  if (!lost.length) return true
  const names = lost.map(b => baseName(b.ref.file))
  const title = lost.length === 1 ? `Save the changes to ${names[0]}?` : `Save the changes to ${lost.length} files?`
  const body = `${lost.length === 1 ? 'Its' : 'Their'} edits are lost if ${what} without saving.${lost.length > 1 ? `\n${names.join(', ')}` : ''}`
  const answer = await actions.choose(title, body, 'Save', "Don't save")
  if (answer === null) return false
  if (answer === 'confirm') {
    for (const buffer of lost) if (!(await saveBuffer(buffer))) return false
  }
  return true
}

/** A view with a file closed: the one shown stays, or the one before it when it was that file. */
function without(view: FileView, ref: FileRef): FileView {
  const at = view.open.findIndex(r => sameRef(r, ref))
  if (at < 0) return view
  const open = view.open.filter((_, i) => i !== at)
  const active = at < view.active || view.active >= open.length ? Math.max(0, view.active - 1) : view.active
  return { ...view, open, active }
}

/** Closes a file of a view, asking first when closing it loses unsaved edits. */
export async function closeFile(owner: string, ref: FileRef): Promise<void> {
  if (!(await askUnsaved(unsavedOnlyIn([owner], [ref]), 'it closes'))) return
  set(s => (s.fileViews[owner] ? { fileViews: { ...s.fileViews, [owner]: without(s.fileViews[owner], ref) } } : s))
}

/** Closes a project's Files tab, asking first about its unsaved files; the board comes back. */
export async function closeFilesTab(projectId: string): Promise<void> {
  const owner = projectOwner(projectId)
  if (!(await askUnsaved(unsavedOnlyIn([owner]), 'the Files tab closes'))) return
  set(s => {
    const { [owner]: _, ...fileViews } = s.fileViews
    const filesTabs = s.filesTabs.filter(p => p !== projectId)
    if (s.mode !== 'files' || s.activeFiles !== projectId) return { fileViews, filesTabs }
    const tab = projectTab(s.tabs, projectId)
    return { fileViews, filesTabs, activeFiles: null, mode: 'boards', activeTab: tab?.path ?? s.activeTab }
  })
}

// Before a session ends: its unsaved files are saved or let go, or (false) it stays.
endingChecks.push(id => askUnsaved(unsavedOnlyIn([sessionOwner(id)]), 'the session ends'))

/**
 * The Files view the pickers (Ctrl+P, Ctrl+Shift+F) open files in: the session in front's, when it
 * has one; else the Files tab of the project in front (a session's own project, a board's, the
 * Files tab's). None with no project in front.
 */
export function ownerInFront(s: State): string | null {
  if (POPOUT) {
    const info = s.terminals[0]
    return info && sessionHasFiles(info) ? sessionOwner(info.id) : null
  }
  if (s.mode === 'files' && s.activeFiles) return projectOwner(s.activeFiles)
  const front = sessionInFront(s)
  if (front) {
    const info = s.terminals.find(t => t.id === front)
    if (info && sessionHasFiles(info)) return sessionOwner(info.id)
    return info?.boardKey ? projectOwner(projectIdOf(info.boardKey)) : null
  }
  return s.activeTab ? projectOwner(projectIdOf(s.activeTab)) : null
}

/**
 * Ctrl+P (`files`) or Ctrl+Shift+F (`grep`): its picker over the window, for the view in front;
 * again, it closes. `seed` is what the search starts on (the editor's selection).
 */
export function togglePicker(kind: 'files' | 'grep', seed?: string) {
  const s = get()
  if (s.picker?.kind === kind) return set({ picker: null })
  const owner = ownerInFront(s)
  if (!owner) {
    actions.toast('Open a project first: its files are those of its code repo.')
    return
  }
  set({ picker: { kind, owner, ...(seed ? { seed } : {}) }, searchOpen: false, contextMenu: null })
}

/** Whether a picker's second action, naming the file in a session's prompt, is there for an owner. */
export function canMention(owner: string): boolean {
  return 'session' in parseOwner(owner)
}

/**
 * Names a file (and lines) in a session's prompt: in its Conversation box while that is the view
 * the session shows or the box is where its prompt is typed (any view but its Terminal, for an
 * agent that keeps a conversation); else typed into its terminal, as a paste.
 */
export function mentionInPrompt(owner: string, ref: FileRef, lines?: { from: number; to?: number }) {
  const o = parseOwner(owner)
  if (!('session' in o)) return
  const s = get()
  const info = s.terminals.find(t => t.id === o.session)
  if (!info) return
  const text = `${mention(info.worktree ?? info.cwd, ref.dir, ref.file, lines)} `
  const view = s.sessionViews[info.id]
  if (hasConversation(info, agentOf(info.agent)) && view !== 'terminal') {
    addToDraft(info.id, text)
    if (view !== 'conversation') actions.toast(`Added ${text.trim()} to the message in its Conversation.`)
  } else {
    api.pty.write(info.id, pasteText(text))
    if (view !== 'terminal') actions.toast(`Typed ${text.trim()} into its terminal.`)
  }
}

/** Files the Changes view shows in its diff, by key, and how many times: kept like open ones. */
const held = new Map<string, { ref: FileRef; count: number }>()

/**
 * Keeps a file's buffer (and its watch) while the Changes view's diff shows it, as an open file
 * would be; the answer lets go.
 */
export function holdBuffer(ref: FileRef): () => void {
  const key = fileKey(ref)
  const entry = held.get(key) ?? { ref, count: 0 }
  entry.count++
  held.set(key, entry)
  syncOpen(get().fileViews)
  return () => {
    if (--entry.count <= 0) held.delete(key)
    // A moment later, as the next file it shows is held first.
    queueMicrotask(() => syncOpen(get().fileViews))
  }
}

/** Opens a file in an owner's Files view without showing it there: a file edited elsewhere (a diff). */
export function keepOpen(owner: string, ref: FileRef) {
  set(s => {
    const view: FileView = s.fileViews[owner] ?? { root: ref.dir, open: [], active: 0 }
    if (view.open.some(r => sameRef(r, ref))) return s
    return { fileViews: { ...s.fileViews, [owner]: { ...view, open: [...view.open, ref] } } }
  })
}

// The open files are watched, and the buffers no view has open any more let go.
let watched = ''
useStore.subscribe((now, before) => {
  if (now.fileViews !== before.fileViews) syncOpen(now.fileViews)
})

/** The files open in a view or held by a diff, by key. */
function openRefs(views: State['fileViews']): Map<string, FileRef> {
  const open = new Map<string, FileRef>()
  for (const view of Object.values(views)) for (const ref of view.open) open.set(fileKey(ref), ref)
  for (const [k, h] of held) open.set(k, h.ref)
  return open
}

let releasing: ReturnType<typeof setTimeout> | undefined
function syncOpen(views: State['fileViews']) {
  const open = openRefs(views)
  const key = JSON.stringify([...open.keys()].sort())
  if (key !== watched) {
    watched = key
    void api.files.watch([...open.values()]).catch(() => {})
  }
  // Let go once the window has drawn the change: an editor showing the buffer goes first (a diff
  // editor refuses to lose a model it still shows), and a file opened again meanwhile is kept.
  clearTimeout(releasing)
  releasing = setTimeout(() => {
    const still = openRefs(get().fileViews)
    for (const [k, buffer] of buffers) {
      if (still.has(k)) continue
      buffers.delete(k)
      buffer.model.dispose()
      mark(k, 'unsaved', false)
      mark(k, 'fileConflicts', false)
    }
  }, 0)
}

// A session gone takes its Files view with it (its unsaved files were asked about first).
useStore.subscribe((now, before) => {
  if (now.terminals === before.terminals) return
  const gone = Object.keys(now.fileViews).filter(o => {
    const p = parseOwner(o)
    return 'session' in p && !now.terminals.some(t => t.id === p.session)
  })
  if (!gone.length) return
  const fileViews = { ...now.fileViews }
  for (const o of gone) delete fileViews[o]
  set({ fileViews })
})

api.on.fileChanged((dir, file) => void changedOnDisk(dir, file))

// The window closing with unsaved files: main asks (`will-prevent-unload`), and a quit asks first.
window.addEventListener('beforeunload', e => {
  if (get().unsaved.length) e.returnValue = false
})
useStore.subscribe((now, before) => {
  if (now.unsaved.length !== before.unsaved.length) api.files.unsaved(now.unsaved.length)
})
