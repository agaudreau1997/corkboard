// The Files view and its quick open (Ctrl+P): the files of a session's folder, or of a board's code
// repo, opened in an editor in the window. What crosses from main (the folders a view may open, a
// file's content) is typed here, and the parts worth testing without a window are pure here too: the
// fuzzy match of a file's path against what is typed, how a file is named in a prompt (`@path`),
// and what a file's bytes are taken for (text to edit, an image, or neither).
//
// The files come from `git ls-files` in the folder, so a .gitignore is respected and nothing has
// to walk a node_modules; git is already needed for everything else the app does with code.

/** A folder a Files view opens: a session's (its worktree, or another repo it was given), or a board's code repo. */
export type FileRoot = { dir: string; name: string }

/** Whose folders a Files view shows: a session's (by its terminal's id), or a board's code repos. */
export type FilesTarget = { session: string } | { board: string }

/**
 * A file as read for the editor: its text, an image (as a data URL, for the lightbox), or a file
 * the editor won't take (binary, too large), or none at all.
 */
export type FileContent =
  | { kind: 'text'; text: string }
  | { kind: 'image'; url: string }
  | { kind: 'binary' }
  | { kind: 'large'; size: number }
  | { kind: 'missing' }

/** The biggest file the editor opens; past this a message says so. */
export const MAX_EDIT_BYTES = 4 * 1024 * 1024
/** The biggest image opened in the lightbox. */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024
/** How many matches the quick open lists. */
export const MAX_PICKS = 60

/** Whether bytes read from a file look like text: no NUL in its first 8 KB, as git decides. */
export function looksLikeText(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, 8000)
  for (let i = 0; i < end; i++) if (bytes[i] === 0) return false
  return true
}

/** A match of a path: its score (higher is better) and where its letters matched, for the highlight. */
export type FileMatch = { path: string; score: number; at: number[] }

const SEPARATORS = '/\\_-. '

/**
 * Where `query` (spaces left out, any case) matches `text` as letters in order, and how well:
 * letters in a row, at the start of a word (after a separator or a lower-to-upper case change) or
 * at the very start score more, and a gap costs a little. Each letter takes the best place it can
 * that still lets the rest match, which a left-to-right greedy pass misses (`ab` in `a_xb_ab`).
 */
export function fuzzyScore(query: string, text: string): { score: number; at: number[] } | null {
  const q = query.replace(/\s+/g, '').toLowerCase()
  if (!q) return { score: 0, at: [] }
  const t = text.toLowerCase()
  const n = q.length
  const m = t.length
  if (n > m) return null
  // The last place each letter of the query can match and still leave room for the rest.
  const last: number[] = new Array(n)
  for (let i = n - 1, j = m - 1; i >= 0; i--) {
    while (j >= 0 && t[j] !== q[i]) j--
    if (j < 0) return null
    last[i] = j--
  }
  const bonus = (j: number) => {
    if (j === 0) return 6
    const prev = text[j - 1]
    if (SEPARATORS.includes(prev)) return 4
    if (prev === prev.toLowerCase() && text[j] !== text[j].toLowerCase()) return 3
    return 0
  }
  // best[i][j]: the best score with letter i of the query at j of the text (-Infinity: none). A
  // gap costs 0.2 a letter up to 6, so every place further back than that costs the same, and the
  // best of those is carried along rather than looked for again at each j.
  const best: Float64Array[] = []
  const from: Int32Array[] = []
  for (let i = 0; i < n; i++) {
    best.push(new Float64Array(m).fill(-Infinity))
    from.push(new Int32Array(m).fill(-1))
    let far = -Infinity
    let farAt = -1
    for (let j = 0; j <= last[i]; j++) {
      if (i > 0 && j >= 7 && best[i - 1][j - 7] > far) {
        far = best[i - 1][j - 7]
        farAt = j - 7
      }
      if (t[j] !== q[i]) continue
      if (i === 0) {
        best[i][j] = 1 + bonus(j) - Math.min(j, 10) * 0.1
        continue
      }
      let top = far === -Infinity ? -Infinity : far - 1.2
      let pick = farAt
      for (let k = Math.max(0, j - 6); k < j; k++) {
        const before = best[i - 1][k]
        if (before === -Infinity) continue
        const s = before + (k === j - 1 ? 8 : -(j - k - 1) * 0.2)
        if (s > top) {
          top = s
          pick = k
        }
      }
      if (pick < 0) continue
      best[i][j] = top + 1 + bonus(j)
      from[i][j] = pick
    }
  }
  let end = -1
  let score = -Infinity
  for (let j = 0; j < m; j++) {
    if (best[n - 1][j] > score) {
      score = best[n - 1][j]
      end = j
    }
  }
  if (end < 0) return null
  const at: number[] = new Array(n)
  for (let i = n - 1, j = end; i >= 0; j = from[i][j], i--) at[i] = j
  return { score, at }
}

/**
 * The files matching what is typed, best first, at most `limit`: a match within the file's name
 * beats one that needs its folders, then the higher score, then the shorter path. An empty query
 * lists the first files as they came, which `git ls-files` sorts.
 */
export function matchFiles(files: string[], query: string, limit = MAX_PICKS): FileMatch[] {
  const q = query.replace(/\s+/g, '')
  if (!q) return files.slice(0, limit).map(path => ({ path, score: 0, at: [] }))
  const found: FileMatch[] = []
  for (const path of files) {
    const cut = path.lastIndexOf('/') + 1
    const inName = fuzzyScore(q, path.slice(cut))
    if (inName) {
      found.push({ path, score: inName.score + 100, at: inName.at.map(i => i + cut) })
      continue
    }
    const whole = fuzzyScore(q, path)
    if (whole) found.push({ path, score: whole.score, at: whole.at })
  }
  found.sort((a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path))
  return found.slice(0, limit)
}

/**
 * How a file is named in a session's prompt: `@path`, relative to the session's own folder when it
 * is in it (as Claude Code's own `@` completion writes it), else absolute; with `#L<n>` or
 * `#L<n>-<m>` for lines.
 */
export function mention(sessionDir: string | undefined, dir: string, file: string, lines?: { from: number; to?: number }): string {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '')
  const full = `${norm(dir)}/${file}`
  const base = sessionDir ? norm(sessionDir) : undefined
  const shown = base && full.startsWith(`${base}/`) ? full.slice(base.length + 1) : full
  const quoted = /\s/.test(shown) ? `"${shown}"` : shown
  if (!lines) return `@${quoted}`
  const range = lines.to && lines.to !== lines.from ? `${lines.from}-${lines.to}` : `${lines.from}`
  return `@${quoted}#L${range}`
}

/** A file's name, its last segment. */
export function baseName(file: string): string {
  return file.slice(file.lastIndexOf('/') + 1)
}

/** Whether a file is opened in the lightbox rather than the editor. */
export function isImageFile(file: string): boolean {
  return /\.(png|jpe?g|gif|webp|bmp|ico|avif)$/i.test(file)
}

// ---- find in files (Ctrl+Shift+F) ----------------------------------------------------------------

/** The search's toggles, as VS Code's: match case, whole word, regular expression. */
export type GrepOptions = { caseSensitive?: boolean; word?: boolean; regex?: boolean }

/** A line that matched: its file, its number (from 1) and its text (cut short past MAX_GREP_LINE). */
export type GrepMatch = { file: string; line: number; text: string }

/** A search's answer: the lines found, at most MAX_GREP_MATCHES, and whether there were more. */
export type GrepResult = { matches: GrepMatch[]; more: boolean }

/** The lines a search lists at most: past this it stops, and says there are more. */
export const MAX_GREP_MATCHES = 2000
/** A matching line's text is cut past this many characters (a minified file has lines of megabytes). */
export const MAX_GREP_LINE = 400

/**
 * `git grep`'s arguments for a query: line numbers, NUL between the fields (so a path holds any
 * character), binary files left out, untracked files in (the ignored still out), and the query
 * as a fixed string unless it is a regular expression (git's extended ones).
 */
export function grepArgs(query: string, opts: GrepOptions): string[] {
  return [
    '--no-optional-locks',
    '-c',
    'core.quotepath=off',
    'grep',
    '-n',
    '-z',
    '-I',
    '--untracked',
    '--no-color',
    ...(opts.caseSensitive ? [] : ['-i']),
    ...(opts.word ? ['-w'] : []),
    opts.regex ? '-E' : '-F',
    '-e',
    query,
  ]
}

/** One line of `git grep -n -z`'s output (`path\0line\0text`); null for anything else. */
export function parseGrepLine(raw: string): GrepMatch | null {
  const a = raw.indexOf('\0')
  const b = a < 0 ? -1 : raw.indexOf('\0', a + 1)
  if (a <= 0 || b < 0) return null
  const line = Number(raw.slice(a + 1, b))
  if (!Number.isInteger(line) || line < 1) return null
  const text = raw.slice(b + 1).replace(/\r$/, '')
  return { file: raw.slice(0, a), line, text: text.length > MAX_GREP_LINE ? `${text.slice(0, MAX_GREP_LINE)}…` : text }
}

/**
 * Where a query matches in a line, for the highlight: `[start, end)` pairs, read again in the
 * window as git matched it (a regular expression that JavaScript reads otherwise just goes
 * unmarked).
 */
export function matchRanges(text: string, query: string, opts: GrepOptions): [number, number][] {
  if (!query) return []
  let pattern = opts.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (opts.word) pattern = `(?<![A-Za-z0-9_])(?:${pattern})(?![A-Za-z0-9_])`
  let re: RegExp
  try {
    re = new RegExp(pattern, opts.caseSensitive ? 'g' : 'gi')
  } catch {
    return []
  }
  const out: [number, number][] = []
  for (let m = re.exec(text); m && out.length < 50; m = re.exec(text)) {
    if (m[0].length === 0) {
      re.lastIndex++
      continue
    }
    out.push([m.index, m.index + m[0].length])
  }
  return out
}

/** The lines found, by file, in the order git listed them. */
export function groupMatches(matches: GrepMatch[]): { file: string; matches: GrepMatch[] }[] {
  const groups = new Map<string, GrepMatch[]>()
  for (const m of matches) {
    if (!groups.has(m.file)) groups.set(m.file, [])
    groups.get(m.file)!.push(m)
  }
  return [...groups].map(([file, list]) => ({ file, matches: list }))
}

// ---- the file tree -------------------------------------------------------------------------------

/** A folder of the tree: its path (`''` for the root), and what is in it, each sorted. */
export type TreeFolder = { path: string; folders: TreeFolder[]; files: string[] }

/** A row of the tree as drawn: a folder (open or shut) or a file, at its depth from the root. */
export type TreeRow =
  | { kind: 'folder'; path: string; name: string; depth: number; open: boolean }
  | { kind: 'file'; path: string; name: string; depth: number }

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }) || (a < b ? -1 : a > b ? 1 : 0)

/**
 * The folders and files of a list of paths (`git ls-files`, `/` between folders), as a tree: in
 * each folder its folders first, then its files, each by name as a person sorts them (any case,
 * `file2` before `file10`), as VS Code's explorer does.
 */
export function fileTree(files: string[]): TreeFolder {
  const root: TreeFolder = { path: '', folders: [], files: [] }
  const folders = new Map<string, TreeFolder>([['', root]])
  const folderOf = (path: string): TreeFolder => {
    const known = folders.get(path)
    if (known) return known
    const cut = path.lastIndexOf('/')
    const made: TreeFolder = { path, folders: [], files: [] }
    folderOf(cut < 0 ? '' : path.slice(0, cut)).folders.push(made)
    folders.set(path, made)
    return made
  }
  for (const file of new Set(files)) {
    const cut = file.lastIndexOf('/')
    folderOf(cut < 0 ? '' : file.slice(0, cut)).files.push(file)
  }
  for (const f of folders.values()) {
    f.folders.sort((a, b) => byName(baseName(a.path), baseName(b.path)))
    f.files.sort((a, b) => byName(baseName(a), baseName(b)))
  }
  return root
}

/** The rows of a tree as drawn: a folder's contents only while it is open (`open` holds folder paths). */
export function treeRows(tree: TreeFolder, open: ReadonlySet<string>): TreeRow[] {
  const rows: TreeRow[] = []
  const walk = (folder: TreeFolder, depth: number) => {
    for (const f of folder.folders) {
      const isOpen = open.has(f.path)
      rows.push({ kind: 'folder', path: f.path, name: baseName(f.path), depth, open: isOpen })
      if (isOpen) walk(f, depth + 1)
    }
    for (const file of folder.files) rows.push({ kind: 'file', path: file, name: baseName(file), depth })
  }
  walk(tree, 0)
  return rows
}

/** The folders a file is in, outermost first: those to open for it to show in the tree. */
export function foldersOf(file: string): string[] {
  const out: string[] = []
  for (let at = file.indexOf('/'); at >= 0; at = file.indexOf('/', at + 1)) out.push(file.slice(0, at))
  return out
}
