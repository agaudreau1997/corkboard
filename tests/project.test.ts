import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  freeBoardKey,
  isIcon,
  jiraPrefixes,
  mainBoardOf,
  sideBoards,
  mergeProjectSettings,
  namesKey,
  normalizeKey,
  parseProjectSettings,
  sharedPrefixKeys,
  patchSettings,
  projectSettingsText,
  ticketLink,
} from '@shared/project'
import { hasBoards, Project } from '../src/main/projects'

describe('project.json', () => {
  it('reads the work flag and nothing else; broken JSON is undefined', () => {
    expect(parseProjectSettings('{ "work": true }')).toEqual({ work: true })
    expect(parseProjectSettings('{ "work": false }')).toEqual({})
    expect(parseProjectSettings('{ "work": "yes", "jira": "https://x" }')).toEqual({})
    expect(parseProjectSettings('{}')).toEqual({})
    expect(parseProjectSettings('[]')).toBeUndefined()
    expect(parseProjectSettings('{ "work": tr')).toBeUndefined()
  })

  it('writes the flag, keeps keys it does not know, and writes no file for nothing', () => {
    expect(projectSettingsText({ work: true })).toBe('{\n  "work": true\n}\n')
    expect(projectSettingsText({})).toBeNull()
    expect(projectSettingsText({ work: false })).toBeNull()
    // A newer build's setting survives a toggle on this one.
    const previous = '{ "work": true, "jira": { "site": "https://example.atlassian.net" } }\n'
    expect(JSON.parse(projectSettingsText({}, previous)!)).toEqual({ jira: { site: 'https://example.atlassian.net' } })
    expect(JSON.parse(projectSettingsText({ work: true }, '{ "work": false, "x": 1 }')!)).toEqual({ work: true, x: 1 })
    expect(projectSettingsText({ work: true }, 'not json')).toBe('{\n  "work": true\n}\n')
  })

  it('reads, writes and keeps an icon that is an image data URI', () => {
    const icon = 'data:image/png;base64,iVBORw0KGgo='
    expect(isIcon(icon)).toBe(true)
    expect(isIcon('https://example.com/icon.png')).toBe(false)
    expect(isIcon('data:text/html;base64,PGI+')).toBe(false)
    expect(parseProjectSettings(JSON.stringify({ icon }))).toEqual({ icon })
    expect(parseProjectSettings('{ "icon": "javascript:alert(1)" }')).toEqual({})
    const text = projectSettingsText({ work: true, icon }, '{ "x": 1 }')!
    expect(text.indexOf('"work"')).toBeLessThan(text.indexOf('"icon"'))
    expect(parseProjectSettings(text)).toEqual({ work: true, icon })
    expect(JSON.parse(text)).toEqual({ work: true, icon, x: 1 })
    // Cleared, the icon goes and what else the file holds stays.
    expect(JSON.parse(projectSettingsText({ work: true }, text)!)).toEqual({ work: true, x: 1 })
  })

  it('reads, writes and keeps a ticket URL that is a web address', () => {
    const ticketUrl = 'https://example.atlassian.net/browse/<ticket>'
    expect(parseProjectSettings(JSON.stringify({ work: true, ticketUrl }))).toEqual({ work: true, ticketUrl })
    expect(parseProjectSettings('{ "ticketUrl": "  http://jira.local/browse/  " }')).toEqual({ ticketUrl: 'http://jira.local/browse/' })
    expect(parseProjectSettings('{ "ticketUrl": "javascript:alert(1)" }')).toEqual({})
    expect(parseProjectSettings('{ "ticketUrl": "file:///etc/passwd" }')).toEqual({})
    expect(parseProjectSettings('{ "ticketUrl": 42 }')).toEqual({})
    const text = projectSettingsText({ work: true, ticketUrl }, '{ "x": 1 }')!
    expect(text.indexOf('"work"')).toBeLessThan(text.indexOf('"ticketUrl"'))
    expect(parseProjectSettings(text)).toEqual({ work: true, ticketUrl })
    expect(JSON.parse(text)).toEqual({ work: true, ticketUrl, x: 1 })
    expect(patchSettings({ work: true, ticketUrl }, { ticketUrl: null })).toEqual({ work: true })
  })

  it('links a work card\'s Jira key to its issue', () => {
    const project = { work: true, ticketUrl: 'https://example.atlassian.net/browse/<ticket>' }
    expect(ticketLink(project, 'SPDI-42')).toBe('https://example.atlassian.net/browse/SPDI-42')
    expect(ticketLink(project, ' spdi-42 ')).toBe('https://example.atlassian.net/browse/SPDI-42')
    // No placeholder: the key goes at the end, so a pasted `…/browse/` works.
    expect(ticketLink({ work: true, ticketUrl: 'https://example.atlassian.net/browse/' }, 'OGC-620')).toBe('https://example.atlassian.net/browse/OGC-620')
    expect(ticketLink({ work: true, ticketUrl: 'https://jira.local/issues?key=<ticket>&x=<ticket>' }, 'A_B-1')).toBe('https://jira.local/issues?key=A_B-1&x=A_B-1')
    // What is not a key gets no link, and so nothing to encode into the address.
    for (const jira of [undefined, '', 'N/A', 'NONE', 'none', 'SPDI-42&x=1', 'SPDI 42', '42']) expect(ticketLink(project, jira)).toBeUndefined()
    expect(ticketLink({ work: true, ticketUrl: 'javascript:alert(<ticket>)' }, 'SPDI-42')).toBeUndefined()
    expect(ticketLink({ work: true, ticketUrl: 'ftp://x/<ticket>' }, 'SPDI-42')).toBeUndefined()
    expect(ticketLink({ work: true }, 'SPDI-42')).toBeUndefined()
    expect(ticketLink({ work: false, ticketUrl: project.ticketUrl }, 'SPDI-42')).toBeUndefined()
    expect(ticketLink(undefined, 'SPDI-42')).toBeUndefined()
  })

  it('reads and writes the main board, a folder at the root, keeping what it does not know', () => {
    expect(parseProjectSettings('{ "board": "cork" }')).toEqual({ board: 'cork' })
    expect(parseProjectSettings('{ "board": "cork/ideas" }')).toEqual({})
    expect(parseProjectSettings('{ "board": ".." }')).toEqual({})
    expect(parseProjectSettings('{ "board": 3 }')).toEqual({})
    const text = projectSettingsText({ board: 'cork' }, '{ "jira": { "site": "https://x" }, "board": "old" }')!
    expect(JSON.parse(text)).toEqual({ board: 'cork', jira: { site: 'https://x' } })
    expect(patchSettings({ board: 'cork', work: true }, { board: null })).toEqual({ work: true })
  })

  it('finds the main board: the one named while it is there, else the first top-level one', () => {
    const top = [{ path: 'moon-base' }, { path: 'old-prototype' }]
    expect(mainBoardOf({}, top)).toBe('moon-base')
    expect(mainBoardOf({ board: 'old-prototype' }, top)).toBe('old-prototype')
    expect(mainBoardOf({ board: 'gone' }, top)).toBe('moon-base')
    expect(mainBoardOf({}, [{ path: 'only' }])).toBe('only')
    expect(mainBoardOf({ board: 'x' }, [])).toBeUndefined()
  })

  it('passes over an archived board for the main one, unless every board is', () => {
    const top = [{ path: 'qa', archived: true }, { path: 'ogc' }]
    expect(mainBoardOf({}, top)).toBe('ogc')
    expect(mainBoardOf({ board: 'qa' }, top)).toBe('ogc')
    expect(mainBoardOf({}, [{ path: 'qa', archived: true }])).toBe('qa')
  })

  it('lists the main board’s children, then the other top-level boards, under the project', () => {
    type Node = { path: string; children: Node[] }
    const node = (path: string, children: Node[] = []): Node => ({ path, children })
    const top = [node('art'), node('cork', [node('cork/ideas')]), node('game')]
    expect(sideBoards(top, 'cork').map(b => b.path)).toEqual(['cork/ideas', 'art', 'game'])
    expect(sideBoards(top, undefined).map(b => b.path)).toEqual(['art', 'cork', 'game'])
  })

  it('patches the settings: a key given replaces, null clears, one left out stays', () => {
    const icon = 'data:image/png;base64,iVBORw0KGgo='
    expect(patchSettings({ work: true }, { icon })).toEqual({ work: true, icon })
    expect(patchSettings({ work: true, icon }, { icon: null })).toEqual({ work: true })
    expect(patchSettings({ work: true, icon }, { work: false })).toEqual({ icon })
    expect(patchSettings({ icon }, {})).toEqual({ icon })
  })

  it('merges both sides of a conflict, this machine first', () => {
    const merged = mergeProjectSettings('{ "work": true, "a": 1 }', '{ "work": false, "b": 2 }')
    expect(JSON.parse(merged!)).toEqual({ work: false, a: 1, b: 2 })
    expect(mergeProjectSettings('{', '{}')).toBeUndefined()
  })
})

describe('Jira keys', () => {
  it('are found whole in a message, not inside a longer key', () => {
    expect(namesKey('ABC-12 Fix the login', 'ABC-12')).toBe(true)
    expect(namesKey('Fix the login (ABC-12)', 'ABC-12')).toBe(true)
    expect(namesKey('Fix the login\n\nRefs: abc-12', 'ABC-12')).toBe(true)
    expect(namesKey('ABC-123 Fix the login', 'ABC-12')).toBe(false)
    expect(namesKey('XABC-12 Fix the login', 'ABC-12')).toBe(false)
    expect(namesKey('ABC-1234', 'ABC-123')).toBe(false)
  })

  it('are kept trimmed and upper case', () => {
    expect(normalizeKey(' spdi-42 ')).toBe('SPDI-42')
    expect(normalizeKey('')).toBeUndefined()
    expect(normalizeKey('   ')).toBeUndefined()
    expect(normalizeKey(undefined)).toBeUndefined()
  })

  it('name their Jira project, and tell when it is the board\'s card prefix', () => {
    expect(jiraPrefixes(['OGC-620', 'ogc-548', undefined, 'BATO-1025', 'not a key', 'MY_PROJ-3'])).toEqual(['OGC', 'BATO', 'MY_PROJ'])
    expect(sharedPrefixKeys('OGC', ['OGC-620', 'OGCB-4', 'SPDI-1', 'ogc-548'])).toEqual(['OGC-620', 'OGC-548'])
    expect(sharedPrefixKeys('RS', ['RSX-1'])).toEqual([])
    expect(sharedPrefixKeys('', ['OGC-620'])).toEqual([])
  })

  it('leave a work board a card prefix of its own', () => {
    expect(freeBoardKey('OGC', ['OGC', 'BATO'])).toBe('OGCB')
    expect(freeBoardKey('SPDI', ['OGC'])).toBe('SPDI')
    expect(freeBoardKey('OGC', ['OGC', 'OGCB'])).toBe('OGCB2')
    expect(freeBoardKey('ABCDEFGH', ['ABCDEFGH'])).toBe('ABCDEFGB')
  })
})

describe('a project made from a folder with no board', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'corkboard-project-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const events = { delta: () => {}, treeChanged: () => {}, committed: () => {}, syncStatus: () => {} }

  it('is told apart from one that has boards, however deep', async () => {
    expect(await hasBoards(dir)).toBe(false)
    expect(await hasBoards(path.join(dir, 'missing'))).toBe(false)
    mkdirSync(path.join(dir, '.git', 'x'), { recursive: true })
    writeFileSync(path.join(dir, '.git', 'x', 'board.json'), '{}')
    expect(await hasBoards(dir)).toBe(false)
    mkdirSync(path.join(dir, 'work', 'game'), { recursive: true })
    writeFileSync(path.join(dir, 'work', 'game', 'board.json'), '{}')
    expect(await hasBoards(dir)).toBe(true)
  })

  it('gets its main board, named in project.json, which it then keeps', async () => {
    const project = new Project({ id: 'side', name: 'Side', boardRoot: dir }, {}, events, { commitDelayMs: 60_000, syncIntervalMs: 60_000 })
    await project.store.init()
    const rel = await project.makeMainBoard('Side project', 'SP')
    expect(rel).toBe('side-project')
    const meta = JSON.parse(readFileSync(path.join(dir, rel, 'board.json'), 'utf8'))
    expect(meta).toMatchObject({ key: 'SP', title: 'Side project', flow: { doing: 'doing', done: 'done' } })
    expect(meta.lists.map((l: { id: string }) => l.id)).toEqual(['todo', 'doing', 'done'])
    expect(JSON.parse(readFileSync(path.join(dir, 'project.json'), 'utf8'))).toEqual({ board: rel })
    expect(project.node().mainBoard).toBe('side:side-project')
    expect(() => project.keepMainBoard(rel, 'deleted')).toThrow(/main board/)
    // Another top-level board, first by title, doesn't take its place: project.json names it.
    const other = await project.store.createBoard('', 'Aardvark')
    expect(project.mainBoard()).toBe(rel)
    expect(() => project.keepMainBoard(other, 'deleted')).not.toThrow()
  })
})
