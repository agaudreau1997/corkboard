// Takes the README's and the docs' screenshots, into docs/images/, so they can be taken again when
// the window changes:
//
//   npm run screenshots          (builds first; `node tests/e2e/screenshots.mjs` reuses the build)
//
// It drives the built app the way the end-to-end test does, on the same made-up board repo
// (fixture.mjs), never a real one: a few more cards, commits and sessions are written into a
// scratch copy so the board looks worked on, and `claude` is a stand-in that only sets the
// terminal titles Claude Code sets and prints a few lines, so nothing real is started or billed.
// The terminals' shell gets a scratch home with a bare prompt, so no one's own shell setup, home
// folder or user name shows in a picture.
//
// SHOT_DIR writes them elsewhere (to compare before replacing them).

import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'
import { COMMITTED, IDEAS, MAIN, TO_FIX, writeFixture } from './fixture.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const appDir = path.resolve(here, '../..')
const shots = process.env.SHOT_DIR ?? path.join(appDir, 'docs/images')
mkdirSync(shots, { recursive: true })

const scratch = mkdtempSync(path.join(os.tmpdir(), 'corkboard-shots-'))
// The folder's name is the project's name in the side panel.
const root = path.join(scratch, 'moon-base')
const codeRepo = path.join(scratch, 'moon-base-game')
const home = path.join(scratch, 'home')
const gitIdentity = { GIT_AUTHOR_NAME: 'Sam Rivera', GIT_AUTHOR_EMAIL: 'sam@example.com', GIT_COMMITTER_NAME: 'Sam Rivera', GIT_COMMITTER_EMAIL: 'sam@example.com' }
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: { ...process.env, ...gitIdentity } }).toString()
const sleep = ms => new Promise(r => setTimeout(r, ms))
const minutesAgo = m => new Date(Date.now() - m * 60_000).toISOString()

// ---- the board repo: the fixture, with a few cards that are being worked on ----

/** The cards the pictures centre on: in Doing and Next up, which the fixture leaves empty. */
const SHOWN = {
  headlights: 'MB-301',
  oxygen: 'MB-302',
  footsteps: 'MB-303',
  pause: 'MB-304',
  quit: 'MB-305',
}

function cardFile({ id, title, list, pos, body = '', labels = [], links = [], sessions = [], updated }) {
  const lines = ['---', `id: ${id}`, `title: ${JSON.stringify(title)}`, `list: ${list}`, `pos: ${pos}`, `created: ${minutesAgo(60 * 24 * 6)}`, `updated: ${updated}`]
  if (labels.length) lines.push('labels:', ...labels.map(l => `  - ${l}`))
  if (links.length) lines.push('links:', ...links.map(l => `  - ${l}`))
  if (sessions.length) {
    lines.push('sessions:')
    for (const s of sessions) {
      const entries = Object.entries(s)
      lines.push(`  - ${entries[0][0]}: ${entries[0][1]}`, ...entries.slice(1).map(([k, v]) => (Array.isArray(v) ? `    ${k}:\n${v.map(x => `      - ${x}`).join('\n')}` : `    ${k}: ${JSON.stringify(v)}`)))
    }
  }
  lines.push('---', '')
  return `${lines.join('\n')}${body ? `\n${body}\n` : ''}`
}

/** Adds a card's front-matter line before the closing `---`. */
function addFront(file, text) {
  writeFileSync(file, readFileSync(file, 'utf8').replace(/\n---\n/, `\n${text}\n---\n`))
}

function dressBoards() {
  const cards = path.join(root, MAIN.path, 'cards')
  const write = card => writeFileSync(path.join(cards, `${card.id}.md`), cardFile(card))
  write({
    id: SHOWN.headlights,
    title: 'Rover headlights flicker inside the hangar',
    list: 'doing',
    pos: 1024,
    updated: minutesAgo(12),
    labels: ['rover', 'lighting'],
    links: [TO_FIX],
    body: [
      'The lights flicker whenever the rover is parked under the hangar roof, and only there.',
      '',
      '- Likely the light probe the hangar swaps in: check its update rate',
      '- Keep the fix out of the night cycle, which uses the same lights',
    ].join('\n'),
    sessions: [
      { id: '6f1c2d4e-0a7b-4c51-9e3f-2b8d7a6c5e41', kind: 'local', started: minutesAgo(60 * 26), cwd: codeRepo, cards: [SHOWN.headlights], name: `${SHOWN.headlights} Rover headlights flicker inside the hangar`, purpose: 'discuss' },
      { id: '9a4e7b21-3c6d-4f80-8b12-5d9e0f1a2c37', kind: 'local-worktree', started: minutesAgo(95), cwd: codeRepo, cards: [SHOWN.headlights], name: `${SHOWN.headlights} Rover headlights flicker inside the hangar` },
    ],
  })
  write({ id: SHOWN.oxygen, title: 'The oxygen meter reads empty after loading a save', list: 'doing', pos: 2048, updated: minutesAgo(30), labels: ['bug', 'ui'], body: 'Reload any save made outside: the meter shows 0 until the first breath.' })
  write({ id: SHOWN.footsteps, title: 'Footsteps on the metal floors', list: 'next', pos: 1024, updated: minutesAgo(200), labels: ['audio'] })
  write({ id: SHOWN.pause, title: 'Pause menu that keeps the game running in co-op', list: 'next', pos: 2048, updated: minutesAgo(210), links: [SHOWN.quit] })
  write({ id: SHOWN.quit, title: "Save the rover's position on quit", list: 'next', pos: 3072, updated: minutesAgo(220) })

  // A few lines between ideas, so the map shows links.
  const ideas = path.join(root, IDEAS.path, 'cards')
  for (const [from, to] of [
    ['IDEA-2', ['IDEA-13', 'IDEA-22']],
    ['IDEA-22', ['IDEA-30']],
    ['IDEA-30', ['IDEA-36']],
  ])
    addFront(path.join(ideas, `${from}.md`), `links:\n${to.map(id => `  - ${id}`).join('\n')}`)

  // The board guide is there, so the side panel doesn't offer one.
  writeFileSync(path.join(root, 'CLAUDE.md'), '# Moon base boards\n\nCards are `cards/<ID>.md`: YAML front matter, then the description.\n')
}

mkdirSync(root)
git(root, 'init', '-q', '-b', 'main')
writeFixture(root)
dressBoards()
const mainMeta = JSON.parse(readFileSync(path.join(root, MAIN.path, 'board.json'), 'utf8'))
mainMeta.codeRepo = codeRepo
writeFileSync(path.join(root, MAIN.path, 'board.json'), `${JSON.stringify(mainMeta, null, 2)}\n`)
git(root, 'add', '-A')
git(root, 'commit', '-q', '-m', 'The Moon base boards')

// ---- the code repo: commits whose trailers name cards, touching files the drawer lists ----

mkdirSync(codeRepo)
git(codeRepo, 'init', '-q', '-b', 'main')
const commit = (files, message) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(codeRepo, name)), { recursive: true })
    writeFileSync(path.join(codeRepo, name), text)
  }
  git(codeRepo, 'add', '-A')
  git(codeRepo, 'commit', '-q', '-m', message)
}
commit({ 'README.md': '# Moon base\n', 'src/rover/rover.gd': 'extends Node3D\n' }, 'Start the rover scene')
commit({ 'src/audio/drill.gd': 'extends AudioStreamPlayer3D\n' }, `Give the drill a sound of its own\n\nCard: ${COMMITTED}`)
commit(
  { 'src/rover/headlights.gd': 'extends SpotLight3D\n# Hold the light still under a roof.\n', 'src/hangar/light_probe.gd': 'extends ReflectionProbe\n' },
  `Update the hangar's light probe once, not every frame\n\nThe probe re-baked each frame and the headlights flickered with it.\n\nCard: ${SHOWN.headlights}`,
)
commit({ 'tests/test_headlights.gd': 'extends GutTest\n' }, `Test the headlights under the hangar roof\n\nCard: ${SHOWN.headlights}`)

// ---- the stand-in for claude, and a shell with nothing personal in it ----

// Answers --version like Claude Code, then plays a session: Claude Code's terminal titles (◐/◑
// while it works, ✳ when it waits) and a few lines of work. A tackle in a worktree or a resumed
// session finishes its turn after a moment; any other keeps working; a cloud one prints its URL.
// The tackle of the oxygen meter's card also writes its transcript, as Claude Code does, where the
// app looks for it (CORKBOARD_TRANSCRIPTS_DIR): the turn so far, a minute's work with a subagent
// done and one in the background, for its Conversation view.
const fakeScript = path.join(scratch, 'fake-claude.mjs')
const oxygenTranscript = String.raw`
const sid = argv.includes('--session-id') ? argv[argv.indexOf('--session-id') + 1] : ''
if (sid && id === ${JSON.stringify(SHOWN.oxygen)} && process.env.CORKBOARD_TRANSCRIPTS_DIR) {
  const cwd = process.cwd()
  const dir = nodePath.join(process.env.CORKBOARD_TRANSCRIPTS_DIR, cwd.replace(/[^A-Za-z0-9]/g, '-'))
  const at = nodePath.join(cwd, 'src/hud/oxygen_meter.gd')
  const save = nodePath.join(cwd, 'src/save/save_game.gd')
  const start = Date.now() - 75_000
  let n = 0
  const line = o => JSON.stringify({ ...o, uuid: sid + '-' + ++n, sessionId: sid, cwd, timestamp: new Date(start + n * 5_000).toISOString() })
  const say = text => line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
  const call = (tool, name, input) => line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: tool, name, input }] } })
  const result = (tool, content, toolUseResult) => line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool, content }] }, toolUseResult })
  const lines = [
    line({ type: 'user', message: { role: 'user', content: argv.at(-1) } }),
    say("I'll read the meter and the code that loads a save first."),
    call('toolu_01', 'Read', { file_path: at }),
    result('toolu_01', 'extends ProgressBar', { type: 'text', file: { filePath: at, numLines: 48 } }),
    call('toolu_02', 'Read', { file_path: save }),
    result('toolu_02', 'extends Node', { type: 'text', file: { filePath: save, numLines: 112 } }),
    call('toolu_03', 'Grep', { pattern: 'tank_changed', path: nodePath.join(cwd, 'src') }),
    result('toolu_03', 'Found 2 files', { mode: 'files_with_matches', numFiles: 2, filenames: ['src/player/tank.gd', 'src/hud/oxygen_meter.gd'] }),
    call('toolu_06', 'Agent', { description: 'Find what else reads the tank', subagent_type: 'Explore', prompt: 'List every reader of the tank.' }),
    result('toolu_06', 'Only the meter and the save.', { status: 'completed', agentId: 'a6e5', agentType: 'Explore', totalDurationMs: 38_000, totalToolUseCount: 9, totalTokens: 21_000 }),
    call('toolu_07', 'Agent', { description: 'Check the other HUD meters', subagent_type: 'general-purpose', run_in_background: true, prompt: 'Do the depth and health meters have the same bug?' }),
    result('toolu_07', 'Async agent launched successfully.', { isAsync: true, status: 'async_launched', agentId: 'a7f1', description: 'Check the other HUD meters' }),
    say('The meter reads the tank once, in \`_ready()\`, and that runs before \`load_game()\` restores it: so it shows **0** until the tank next changes, at the first breath. It should read the tank again once a save is loaded.'),
    call('toolu_04', 'Edit', { file_path: at, old_string: 'value = tank.oxygen', new_string: 'value = tank.oxygen\n\tSaveGame.loaded.connect(_on_loaded)' }),
    result('toolu_04', 'The file has been updated.', {
      structuredPatch: [{ oldStart: 9, oldLines: 4, newStart: 9, newLines: 9, lines: [' func _ready() -> void:', ' \ttank.tank_changed.connect(_on_tank_changed)', ' \tvalue = tank.oxygen', '+\tSaveGame.loaded.connect(_on_loaded)', ' ', '+', '+func _on_loaded() -> void:', '+\tvalue = tank.oxygen', '+'] }],
    }),
    call('toolu_05', 'Bash', { command: 'godot --headless -s addons/gut/gut_cmdln.gd -gdir=res://tests -gexit', description: 'Run the tests' }),
    result('toolu_05', 'All tests passed', { stdout: 'Totals\nScripts           6\nTests            21\nPassing Tests    21\n\n---- All tests passed! ----', stderr: '' }),
    say('The meter now shows the restored tank as soon as a save loads, and the tests pass. Moving the card to Done.'),
  ]
  mkdirSync(dir, { recursive: true })
  writeFileSync(nodePath.join(dir, sid + '.jsonl'), lines.join('\n') + '\n')
}
`
writeFileSync(
  fakeScript,
  [
    "import { mkdirSync, writeFileSync } from 'node:fs'",
    "import nodePath from 'node:path'",
    'const argv = process.argv.slice(2)',
    "if (argv[0] === '--version') { console.log('2.1.300 (Claude Code)'); process.exit(0) }",
    "const title = t => process.stdout.write('\\x1b]0;' + t + '\\x07')",
    "if (argv[0] === '--cloud') { console.log('Created https://claude.ai/code/session_moonbase'); process.exit(0) }",
    "const name = argv[argv.indexOf('-n') + 1] ?? 'Claude Code'",
    "const id = argv.includes('-n') ? name.split(' ')[0] : 'the card'",
    oxygenTranscript,
    "const lines = argv.includes('--resume')",
    "  ? ['Resumed. Back on ' + id + ': the probe fix is in, the test passes.', '', 'Next: the night cycle, which uses the same lights. Go ahead?']",
    "  : ['Reading the card ' + id + ' and the code it names.', '', '  read   cards/' + id + '.md', '  read   src/hud/oxygen_meter.gd', '  search \"load_game\" in src/', '', 'The meter is filled before the save restores the tank: moving it after load_game().']",
    "const wait = argv.includes('-w') || argv.includes('--resume')",
    'let frame = 0',
    "const spin = setInterval(() => title((frame++ % 2 ? '\\u25d1 ' : '\\u25d0 ') + name), 250)",
    'lines.forEach((l, i) => setTimeout(() => console.log(l), 150 * i))',
    "if (wait) setTimeout(() => { clearInterval(spin); title('\\u2733 ' + name) }, 1500)",
    "process.stdin.on('data', () => {})",
    'setInterval(() => {}, 1 << 30)',
    '',
  ].join('\n'),
)
const fakeClaude = path.join(scratch, 'claude')
writeFileSync(fakeClaude, `#!/bin/bash\nexec '${process.execPath}' '${fakeScript}' "$@"\n`)
chmodSync(fakeClaude, 0o755)
mkdirSync(home)
const prompt = `PS1='\\W $ '\n`
writeFileSync(path.join(home, '.bashrc'), prompt)
writeFileSync(path.join(home, '.bash_profile'), `. ~/.bashrc\n`)

const app = await electron.launch({
  args: [appDir],
  cwd: appDir,
  env: {
    ...process.env,
    // The built renderer, not a dev server's, as in a terminal of an app started by `npm run dev`.
    ELECTRON_RENDERER_URL: '',
    HOME: home,
    SHELL: '/bin/bash',
    CORKBOARD_ROOT: root,
    CORKBOARD_USER_DATA: path.join(scratch, 'profile'),
    CORKBOARD_HIDDEN: '1',
    CORKBOARD_SYNC_INTERVAL_MS: '0',
    CORKBOARD_CLAUDE_BIN: fakeClaude,
    // No other agent, whatever this machine has installed: the pictures show Claude Code alone.
    CORKBOARD_AGY_BIN: path.join(scratch, 'no-agy'),
    CORKBOARD_CODEX_BIN: path.join(scratch, 'no-codex'),
    CORKBOARD_OPEN_URL_LOG: path.join(scratch, 'opened-urls.txt'),
    CORKBOARD_DESKTOP_SESSIONS_DIR: path.join(scratch, 'desktop-sessions'),
    CORKBOARD_CLAUDE_PROJECTS_DIR: path.join(scratch, 'claude-projects'),
    // The Conversation view's transcripts: a scratch folder, never this machine's own sessions.
    CORKBOARD_TRANSCRIPTS_DIR: path.join(scratch, 'transcripts'),
    CORKBOARD_UPDATES: '0',
    // The window is offscreen, so never in front: every turn of a stand-in session would otherwise
    // be a real desktop notification, for a session no one on this machine started.
    CORKBOARD_NOTIFY_LOG: path.join(scratch, 'notices.txt'),
    ...gitIdentity,
  },
})
const page = await app.firstWindow()
await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {})
const shot = async (name, clip) => {
  await sleep(400)
  await page.screenshot({ path: path.join(shots, `${name}.png`), ...(clip ? { clip } : {}) })
  console.log(`${name}.png`)
}
const openCard = async id => {
  // The card modal is over the board: close the one open first.
  if (await page.locator('.card-modal').count()) await page.locator('.card-modal').getByRole('button', { name: 'Close', exact: true }).click()
  await page.locator(`.card[data-card="${id}"]`).first().click()
  await page.locator('.card-modal .card-id', { hasText: id }).waitFor()
}
const tackleIn = async place => {
  await page.locator('.card-modal').getByRole('button', { name: 'Tackle in…' }).click()
  await page.locator('.ctx-menu [role="menuitem"]', { has: page.locator('.ctx-label', { hasText: new RegExp(`^${place}$`) }) }).last().click()
}

/**
 * Back to the board from the session a tackle brought to the front: the first button of the
 * project's row in the tab bar, its board's tab.
 */
const backToBoard = async () => {
  if (await page.locator('.session-view').isVisible()) await page.locator('.tabbar .tab-head .tab').first().click()
  await page.locator('.board-pane').waitFor()
}

let failed = false
try {
  await page.getByRole('treeitem').first().waitFor()
  // The project's row opens its main board, the fixture's first top-level one.
  await page.locator('.project-row').first().click()
  await page.locator('.column').first().waitFor()

  // The board, as it opens.
  await shot('board')

  // The map of the ideas board, laid out list by list.
  await page.locator('.board-head .boards-button').click()
  await page.locator('.ctx-menu [role="menuitem"]', { has: page.locator('.ctx-label', { hasText: new RegExp(`^[\\s\u2003]*${IDEAS.title}$`) }) }).click()
  await page.getByRole('tab', { name: 'Map' }).click()
  await page.locator('.map-node').first().waitFor()
  await sleep(600)
  await shot('map')

  // The card modal: its links, its commits and its sessions. Back by the project's row, since the map took
  // over the project's one tab.
  await page.locator('.project-row').first().click()
  await page.locator('.column').first().waitFor()
  await openCard(SHOWN.headlights)
  await page.locator('.card-modal').getByRole('tab', { name: /^Commits/ }).click()
  await page.locator('.card-modal .commits li').nth(1).waitFor()
  await shot('drawer')

  // Sessions in the side panel: a worktree tackle and a resumed session that wait for you, a cloud
  // one, and a tackle still working. Each comes to the front as it starts; the board is taken back.
  await openCard(SHOWN.footsteps)
  await tackleIn('In a terminal, in a worktree')
  await page.locator('.session-row').first().waitFor()
  await backToBoard()
  await openCard(SHOWN.headlights)
  await page.locator('.card-modal .sessions li', { hasText: 'Worktree' }).getByRole('button', { name: 'Resume' }).click()
  await page.locator('.session-row').nth(1).waitFor()
  await backToBoard()
  await openCard(SHOWN.pause)
  await tackleIn('In Claude Cloud')
  await page.getByRole('dialog').getByRole('button', { name: 'Start cloud session' }).click()
  await page.locator('.session-row').nth(2).waitFor()
  await backToBoard()
  await openCard(SHOWN.oxygen)
  await page.locator('.card-modal').getByRole('button', { name: 'Tackle', exact: true }).click()
  await page.locator('.session-row').nth(3).waitFor()
  await backToBoard()
  await page.mouse.move(700, 450)
  await page.locator('.kanban').evaluate(el => (el.scrollLeft = 0))
  // The waiting ones finish their turn out of sight, so their rows stand out.
  await sleep(2500)

  // The front page's picture: the board, a card open, its sessions in the side panel.
  await openCard(SHOWN.headlights)
  await page.locator('.kanban').evaluate(el => (el.scrollLeft = 0))
  await shot('hero')

  // The project and its sessions in the side panel, alone.
  await page.locator('.card-modal').getByRole('button', { name: 'Close' }).click()
  await page.mouse.move(700, 300)
  const panel = await page.locator('.project[data-project]').first().boundingBox()
  await shot('terminals', { x: panel.x, y: panel.y, width: panel.width, height: panel.height })

  // A session's Conversation: the oxygen meter's tackle at work (the stand-in wrote its transcript),
  // its card in the bar at the top, and the card moved to Done in its file, as an agent can do by
  // hand, on a line of its own. The card goes back to Doing after, for the pictures that follow.
  await page.locator('.session-row', { hasText: SHOWN.oxygen }).click()
  await page.locator('.session-view .conversation .ev-text').first().waitFor()
  const oxygenFile = path.join(root, MAIN.path, 'cards', `${SHOWN.oxygen}.md`)
  const oxygenCard = readFileSync(oxygenFile, 'utf8')
  writeFileSync(oxygenFile, oxygenCard.replace(/^list: doing$/m, 'list: done'))
  await page.locator('.session-view .ev-move').waitFor()
  await page.mouse.move(700, 300)
  await shot('conversation')
  writeFileSync(oxygenFile, oxygenCard)
  await page.locator('.session-view .ev-move').nth(1).waitFor()
  await backToBoard()

  // The same window in a project's own colours, picked in its settings.
  await page.locator('.project-row').first().click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: /Project settings…/ }).click()
  await page.getByRole('dialog').locator('.set-nav [data-section="colours"]').click()
  await page.getByRole('dialog').getByRole('button', { name: 'Cork' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  await page.mouse.move(700, 300)
  await sleep(600)
  await shot('colours')
} catch (error) {
  console.log('FAIL', error)
  failed = true
  await page.screenshot({ path: path.join(scratch, 'failure.png') }).catch(() => {})
} finally {
  await app.close()
}
console.log(`scratch: ${scratch}\nshots: ${shots}`)
process.exit(failed ? 1 : 0)
