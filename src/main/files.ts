// The disk behind the Files view (src/renderer/src/components/FilesView.tsx): the files of a folder
// as git lists them, a file read for the editor or saved from it, and a watch on the files a window
// has open, so one the agent rewrites is read again there.
//
// A window may only reach the folders main gave it as roots (a session's folders, a board's code
// repos: `FileRoots`), and only files inside them: a path that climbs out, or a symlink that leads
// out, is refused. The renderer names a root and a path; main checks both.
//
// The watch is on each open file's folder, not the file: an agent (or an editor) that saves by
// writing a new file and renaming it over the old one leaves a watch on the file itself watching
// nothing. A change is sent as it is; the window reads the file again and decides what it means
// (nothing, when it is what it saved itself).

import { type FSWatcher, promises as fs, watch } from 'node:fs'
import path from 'node:path'
import { type FileContent, type FileRoot, isImageFile, looksLikeText, MAX_EDIT_BYTES, MAX_IMAGE_BYTES } from '@shared/files'
import { git } from './git'

/** The folders windows were given to open files in: only those are read and written. */
export class FileRoots {
  private dirs = new Set<string>()

  /** Takes the roots in, for later calls to name them. */
  allow(roots: FileRoot[]): FileRoot[] {
    for (const r of roots) this.dirs.add(path.resolve(r.dir))
    return roots
  }

  /** The file `file` names in `dir`, checked: an error when the folder is no root, or the path leaves it. */
  async resolve(dir: string, file: string): Promise<string> {
    const base = path.resolve(dir)
    if (!this.dirs.has(base)) throw new Error('That folder is not open here.')
    if (typeof file !== 'string' || !file || file.includes('\0')) throw new Error('No such file.')
    const full = path.resolve(base, file)
    if (!inside(base, full)) throw new Error('That file is outside the folder.')
    // A symlink (the file, or a folder on its way) must not lead out either. A file not there yet
    // is checked by its folder.
    const realBase = await fs.realpath(base)
    let real: string
    try {
      real = await fs.realpath(full)
    } catch {
      real = path.join(await fs.realpath(path.dirname(full)).catch(() => path.dirname(full)), path.basename(full))
    }
    if (!inside(realBase, real)) throw new Error('That file is outside the folder.')
    return full
  }

  has(dir: string): boolean {
    return this.dirs.has(path.resolve(dir))
  }
}

function inside(base: string, file: string): boolean {
  const rel = path.relative(base, file)
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/** The files of a folder, as git lists them: tracked and untracked, the ignored left out; `/` between folders. */
export async function listFiles(dir: string): Promise<string[]> {
  const out = await git(dir, ['--no-optional-locks', '-c', 'core.quotepath=off', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'])
  return [...new Set(out.split('\0').filter(Boolean))]
}

/** A file as the editor takes it: its text, an image to show, or why it won't open. */
export async function readFile(full: string): Promise<FileContent> {
  let stat
  try {
    stat = await fs.stat(full)
  } catch {
    return { kind: 'missing' }
  }
  if (!stat.isFile()) return { kind: 'missing' }
  if (isImageFile(full)) {
    if (stat.size > MAX_IMAGE_BYTES) return { kind: 'large', size: stat.size }
    const bytes = await fs.readFile(full)
    return { kind: 'image', url: `data:${imageMime(full)};base64,${bytes.toString('base64')}` }
  }
  if (stat.size > MAX_EDIT_BYTES) return { kind: 'large', size: stat.size }
  const bytes = await fs.readFile(full)
  if (!looksLikeText(bytes)) return { kind: 'binary' }
  return { kind: 'text', text: bytes.toString('utf8') }
}

function imageMime(file: string): string {
  const ext = path.extname(file).slice(1).toLowerCase()
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg'
  if (ext === 'ico') return 'image/x-icon'
  return `image/${ext}`
}

/** Saves the editor's text, in place (the file keeps its mode and links), making its folder if it went. */
export async function writeFile(full: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(full), { recursive: true })
  await fs.writeFile(full, text, 'utf8')
}

/**
 * Watches the files open in a window: a watch per folder holding one, which sends the files of it
 * that changed, a little after the last write of a burst.
 */
export class OpenFilesWatch {
  private folders = new Map<string, { watcher: FSWatcher; names: Map<string, { dir: string; file: string }> }>()
  private timers = new Map<string, NodeJS.Timeout>()

  constructor(
    private send: (dir: string, file: string) => void,
    private debounceMs = 150,
  ) {}

  /** Watches exactly these files (`full` is the checked path of `file` in `dir`). */
  set(files: { dir: string; file: string; full: string }[]): void {
    const wanted = new Map<string, Map<string, { dir: string; file: string }>>()
    for (const f of files) {
      const folder = path.dirname(f.full)
      if (!wanted.has(folder)) wanted.set(folder, new Map())
      wanted.get(folder)!.set(path.basename(f.full), { dir: f.dir, file: f.file })
    }
    for (const [folder, entry] of this.folders) {
      if (!wanted.has(folder)) {
        entry.watcher.close()
        this.folders.delete(folder)
      }
    }
    for (const [folder, names] of wanted) {
      const entry = this.folders.get(folder)
      if (entry) {
        entry.names = names
        continue
      }
      try {
        const made = { watcher: watch(folder, (_event, name) => name && this.changed(folder, String(name))), names }
        made.watcher.on('error', () => {})
        this.folders.set(folder, made)
      } catch {
        // A folder gone: the file shows as missing when it is read.
      }
    }
  }

  stop(): void {
    this.set([])
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
  }

  private changed(folder: string, name: string): void {
    const which = this.folders.get(folder)?.names.get(name)
    if (!which) return
    const key = path.join(folder, name)
    clearTimeout(this.timers.get(key))
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key)
        this.send(which.dir, which.file)
      }, this.debounceMs),
    )
  }
}
