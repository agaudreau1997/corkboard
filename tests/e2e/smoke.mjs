// End-to-end smoke test: drives the built app with Playwright on a scratch board repo, with a
// stand-in `claude` that records its arguments, so nothing real is started or billed.
//
//   npm run build && node tests/e2e/smoke.mjs [board repo to start from]
//
// The board repo is made up by fixture.mjs for every run. A board repo given instead is cloned at
// its first commit, and must have the fixture's shape: the checks name its boards, lists and ids.
//
// Screenshots go to $SHOT_DIR (default: ./test-results). Exits 1 on the first failed check.
//
// CORKBOARD_E2E_EXECUTABLE runs the same checks against a packaged app instead of the dev build,
// e.g. dist/linux-unpacked/corkboard after `npm run dist:linux`.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'
import {
  CHILDREN,
  COMMITTED,
  FACTIONS,
  IDEAS,
  KEYED,
  LABELS,
  MAIN,
  ORDERED,
  PERFORMANCE,
  SPARE,
  STORY,
  TO_FIX,
  UNKEYED,
  WORK,
  writeFixture,
  writeWorkFixture,
} from './fixture.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const appDir = path.resolve(here, '../..')
const source = process.argv[2]
const shots = process.env.SHOT_DIR ?? path.join(appDir, 'test-results')
mkdirSync(shots, { recursive: true })

const scratch = mkdtempSync(path.join(os.tmpdir(), 'corkboard-e2e-'))
const root = path.join(scratch, 'board')
const codeRepo = path.join(scratch, 'code')
// A scratch bare remote, so the app's sync pushes there and never to the real board repo; a
// second clone of it plays the other machine.
const remote = path.join(scratch, 'remote.git')
const otherMachine = path.join(scratch, 'other-machine')
// Commits made here and by the app, on a machine with no git identity of its own (CI).
const gitIdentity = { GIT_AUTHOR_NAME: 'E2E', GIT_AUTHOR_EMAIL: 'e2e@example.com', GIT_COMMITTER_NAME: 'E2E', GIT_COMMITTER_EMAIL: 'e2e@example.com' }
const seed = path.join(scratch, 'seed')
if (source) {
  // A board repo given: as it was first committed, so what its boards hold today never changes
  // what the checks see.
  execFileSync('git', ['clone', '-q', source, seed])
  const firstCommit = execFileSync('git', ['rev-list', '--max-parents=0', 'HEAD'], { cwd: seed }).toString().trim().split('\n')[0]
  execFileSync('git', ['checkout', '-q', '-B', 'main', firstCommit], { cwd: seed })
} else {
  mkdirSync(seed)
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: seed })
  writeFixture(seed)
  execFileSync('git', ['add', '-A'], { cwd: seed })
  execFileSync('git', ['commit', '-q', '-m', 'The fixture boards'], { cwd: seed, env: { ...process.env, ...gitIdentity } })
}
execFileSync('git', ['clone', '-q', '--bare', seed, remote])
execFileSync('git', ['clone', '-q', remote, root])
execFileSync('git', ['clone', '-q', remote, otherMachine])
for (const dir of [root, otherMachine]) {
  execFileSync('git', ['config', 'user.email', 'e2e@example.com'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 'E2E'], { cwd: dir })
}
// A code repo with a commit naming a card, so the card shows it, and one naming a Jira key, which
// the work project's card shows (the personal project ignores it: no trailer).
mkdirSync(codeRepo)
execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: codeRepo })
execFileSync('git', ['-c', 'user.email=e@x', '-c', 'user.name=E', 'commit', '-q', '--allow-empty', '-m', `Fix the drill sound\n\nCard: ${COMMITTED}`], { cwd: codeRepo })
execFileSync('git', ['-c', 'user.email=e@x', '-c', 'user.name=E', 'commit', '-q', '--allow-empty', '-m', `${KEYED.jira} Fix the login form on Safari`], { cwd: codeRepo })
// Its own scratch bare remote, not pushed to yet: the status bar pushes it there (setting the
// upstream), and pulls what a second clone pushed.
const codeRemote = path.join(scratch, 'code-remote.git')
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', codeRemote])
execFileSync('git', ['remote', 'add', 'origin', codeRemote], { cwd: codeRepo })
// The work project's board repo: no remote, added to the app during the test.
const workRoot = path.join(scratch, 'client-boards')
mkdirSync(workRoot)
execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: workRoot })
writeWorkFixture(workRoot, codeRepo)
execFileSync('git', ['add', '-A'], { cwd: workRoot })
execFileSync('git', ['commit', '-q', '-m', 'The client boards'], { cwd: workRoot, env: { ...process.env, ...gitIdentity } })
const mainMeta = JSON.parse(readFileSync(path.join(root, MAIN.path, 'board.json'), 'utf8'))
mainMeta.codeRepo = codeRepo
// The board's run command: a stand-in dev server that notes each start and where it ran, then
// waits to be stopped.
const runLog = path.join(scratch, 'runs.txt')
const runScript = path.join(scratch, 'dev-server.mjs')
writeFileSync(
  runScript,
  `import { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(runLog)}, process.cwd() + '\\n')\nconsole.log('serving')\nsetInterval(() => {}, 1000)\n`,
)
mainMeta.run = { command: `${process.platform === 'win32' ? '& ' : ''}"${process.execPath}" "${runScript}"` }
writeFileSync(path.join(root, MAIN.path, 'board.json'), `${JSON.stringify(mainMeta, null, 2)}\n`)
// No CLAUDE.md, as in a board repo made before the app wrote one, so the side panel offers it.
if (existsSync(path.join(root, 'CLAUDE.md'))) execFileSync('git', ['rm', '-q', 'CLAUDE.md'], { cwd: root })
if (existsSync(path.join(root, 'AGENTS.md'))) execFileSync('git', ['rm', '-q', 'AGENTS.md'], { cwd: root })
execFileSync('git', ['commit', '-qam', 'e2e: point at the scratch code repo'], { cwd: root })

const fakeLog = path.join(scratch, 'claude-calls.txt')
const urlLog = path.join(scratch, 'opened-urls.txt')
const openedUrls = () => (existsSync(urlLog) ? readFileSync(urlLog, 'utf8').split('\n').filter(Boolean) : [])
const fakeCalls = () => (existsSync(fakeLog) ? readFileSync(fakeLog, 'utf8').split('\n--\n').filter(Boolean) : [])
/** The stand-in's calls that started sessions (the app also asks it for --version, and for a theme). */
const sessionCalls = () => fakeCalls().filter(c => !c.startsWith('--version') && !c.startsWith('-p') && !c.startsWith('auth'))
/** Its `claude auth …` calls: the settings asking who is signed in, a tackle checking, a sign-in. */
const authCalls = () => fakeCalls().filter(c => c.startsWith('auth'))
/** Its headless calls: `claude -p`, which the project settings ask for a theme and an icon. */
const suggestCalls = () => fakeCalls().filter(c => c.startsWith('-p'))
// The colours and the logo the stand-in answers with, as a session that read the code repo would.
const SUGGESTED = {
  name: 'Lantern',
  colors: {
    background: '#101418',
    surface: '#1b2027',
    text: '#e6eaf0',
    line: '#2a313a',
    accent: '#f5a623',
    link: '#5b8def',
    success: '#4cb782',
    danger: '#e05c5c',
  },
  icon: 'build/icon.png',
  notes: 'The custom properties in src/app.css, and the favicon it points at.',
}
// Records its argv, then parses it the way Claude Code does (--add-dir and --mcp-config take every
// argument up to the next option), so a prompt an option swallowed shows up on screen as "prompt=none". It is a
// Node script so it runs on Windows too, behind a launcher the terminal's shell runs: a bash script
// on Unix, a .ps1 on Windows (PowerShell runs that itself, so a prompt's quotes and newlines reach
// Node intact; a .cmd would go through cmd.exe, which mangles them).
const envLog = path.join(scratch, 'fake-claude-env.txt')
/** The environment of each session the stand-in was started for, in sessionCalls() order. */
const sessionEnvs = () =>
  existsSync(envLog) ? readFileSync(envLog, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
// A stand-in companion mod (CORKBOARD_MOD_DIR), so the test never hands a session the real one:
// a plugin folder of the same shape, whose hooks module does nothing.
const standInMod = path.join(scratch, 'mod')
mkdirSync(path.join(standInMod, '.claude-plugin'), { recursive: true })
mkdirSync(path.join(standInMod, 'hooks'), { recursive: true })
writeFileSync(
  path.join(standInMod, '.claude-plugin', 'plugin.json'),
  JSON.stringify({ name: 'corkboard-mod-stand-in', version: '0.0.0', description: 'a stand-in' }, null, 2),
)
writeFileSync(path.join(standInMod, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./hooks.ts'] }, null, 2))
writeFileSync(path.join(standInMod, 'hooks', 'hooks.ts'), 'export function register() {}\n')
const transcriptsDir = path.join(scratch, 'transcripts')
// Where images attached to a message in the Conversation view are written for the agent.
const attachDir = path.join(scratch, 'attachments')
const fakeScript = path.join(scratch, 'fake-claude.mjs')
writeFileSync(
  fakeScript,
  [
    "import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'",
    "import nodePath from 'node:path'",
    'const argv = process.argv.slice(2)',
    `appendFileSync(${JSON.stringify(fakeLog)}, argv.map(a => a + '\\0').join('') + '\\n--\\n')`,
    // The session's own environment, for the companion mod's variables. Written for the calls
    // sessionCalls() keeps and no others (a --version probe, a headless -p of a suggestion), so
    // the two files line up.
    "const mine = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('CORKBOARD_') || k === 'CLAUDE_CODE_ENABLE_FUNCTION_HOOKS' || k === 'CLAUDE_CONFIG_DIR'))",
    // A bare `claude` (a folder's trust question, opened from the app) starts no session either.
    `if (argv.length && argv[0] !== '--version' && argv[0] !== '-p' && argv[0] !== 'auth') appendFileSync(${JSON.stringify(envLog)}, JSON.stringify(mine) + '\\n')`,
    // `auth status` and `auth login`, per config folder: the usual account is signed in, a folder
    // of CLAUDE_CONFIG_DIR once `auth login` has left its mark there. Signed out, the JSON comes all
    // the same, with exit 1, as the real one does.
    "if (argv[0] === 'auth') {",
    '  const dir = process.env.CLAUDE_CONFIG_DIR',
    "  const mark = dir && nodePath.join(dir, 'signed-in')",
    "  if (argv[1] === 'login') {",
    '    mkdirSync(dir, { recursive: true })',
    "    writeFileSync(mark, '')",
    "    console.log('Login successful.')",
    '    process.exit(0)',
    '  }',
    '  const signedIn = !dir || existsSync(mark)',
    "  console.log(JSON.stringify(signedIn ? { loggedIn: true, email: dir ? 'work@example.com' : 'personal@example.com', subscriptionType: dir ? 'team' : 'max' } : { loggedIn: false, authMethod: 'none' }))",
    '  process.exit(signedIn ? 0 : 1)',
    '}',
    // A session started with an id writes a transcript, as Claude Code does, where the app looks
    // for it (CORKBOARD_TRANSCRIPTS_DIR): its prompt, a sentence, and a command still running.
    "const sid = argv.includes('--session-id') ? argv[argv.indexOf('--session-id') + 1] : ''",
    "if (sid && process.env.CORKBOARD_TRANSCRIPTS_DIR) {",
    "  const tdir = nodePath.join(process.env.CORKBOARD_TRANSCRIPTS_DIR, process.cwd().replace(/[^A-Za-z0-9]/g, '-'))",
    '  mkdirSync(tdir, { recursive: true })',
    "  const line = (n, o) => JSON.stringify({ ...o, uuid: sid + '-' + n, sessionId: sid, cwd: process.cwd() }) + '\\n'",
    "  const said = (n, content) => line(n, { type: 'assistant', message: { role: 'assistant', content } })",
    "  appendFileSync(nodePath.join(tdir, sid + '.jsonl'),",
    "    JSON.stringify({ type: 'queue-operation', operation: 'enqueue' }) + '\\n' +",
    "    line(1, { type: 'user', message: { role: 'user', content: argv.at(-1) } }) +",
    "    said(2, [{ type: 'text', text: 'On it.' }]) +",
    "    said(3, [{ type: 'tool_use', id: 'toolu_' + sid, name: 'Bash', input: { command: 'npm test' } }]))",
    '}',
    "const cloud = argv[0] === '--cloud'",
    "let prompt = 'none'",
    'for (let i = 0; i < argv.length; ) {',
    '  const a = argv[i]',
    "  if (a === '--add-dir' || a === '--mcp-config') for (i++; i < argv.length && !argv[i].startsWith('-'); i++);",
    "  else if (['-n', '--session-id', '-w', '--resume', '--plugin-dir'].includes(a)) i += 2",
    "  else if (a === '--cloud') {",
    "    if (i + 1 < argv.length) prompt = 'given'",
    '    i += 2',
    "  } else if (a === '--version' || a === 'update') i++",
    '  else {',
    "    prompt = 'given'",
    '    i++',
    '  }',
    '}',
    'console.log(`FAKE CLAUDE in ${process.cwd()} prompt=${prompt}`)',
    "if (cloud) console.log('Created https://claude.ai/code/session_fake123')",
    // A headless `claude -p` (the project settings asking for a theme): the colours in a fenced
    // block with a sentence around it, as a session answers. Run anywhere but the code repo it
    // answers prose only, so the test sees what the modal does with an answer it cannot read.
    `const suggested = ${JSON.stringify(JSON.stringify(SUGGESTED, null, 2))}`,
    `const repoName = ${JSON.stringify(path.basename(codeRepo))}`,
    "if (argv.includes('-p')) {",
    '  if (nodePath.basename(process.cwd()) === repoName) {',
    "    console.log('Here is what this repo paints itself in:\\n\\n```json\\n' + suggested + '\\n```\\n')",
    "  } else console.log('I had a look around, but this folder has no colours of its own.')",
    '}',
    '',
  ].join('\n'),
)
const psQuote = s => `'${s.replaceAll("'", "''")}'`
const shQuote = s => `'${s.replaceAll("'", `'\\''`)}'`
const fakeClaude = path.join(scratch, process.platform === 'win32' ? 'fake-claude.ps1' : 'fake-claude')
// The stand-in agent's screen and keyboard, for the Conversation view's composer and ask buttons:
// started in a session's terminal, it takes its input raw and writes each chunk that reaches the
// pty to a log, a JSON string a line, and draws whatever the test puts in its screen file, as a TUI
// draws its dialogs. Ctrl+C ends it.
const ptyRecorder = path.join(scratch, 'pty-recorder.mjs')
const ptyLog = path.join(scratch, 'pty-input.txt')
const ptyScreen = path.join(scratch, 'pty-screen.txt')
writeFileSync(
  ptyRecorder,
  [
    "import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'",
    'const [log, screen] = process.argv.slice(2)',
    "writeFileSync(log, '')",
    'process.stdin.setRawMode(true)',
    'process.stdin.resume()',
    "process.stdin.on('data', chunk => {",
    "  const text = chunk.toString('utf8')",
    "  appendFileSync(log, JSON.stringify(text) + '\\n')",
    "  if (text === '\\x03') process.exit(0)",
    '})',
    "let drawn = ''",
    'setInterval(() => {',
    "  const now = existsSync(screen) ? readFileSync(screen, 'utf8') : ''",
    '  if (now === drawn) return',
    '  drawn = now',
    "  process.stdout.write('\\x1b[2J\\x1b[H' + now.replace(/\\n/g, '\\r\\n'))",
    '}, 50)',
    '',
  ].join('\n'),
)
/** Everything that reached the recorder's pty, in one string. */
const ptyInput = () => (existsSync(ptyLog) ? readFileSync(ptyLog, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).join('') : '')
writeFileSync(
  fakeClaude,
  process.platform === 'win32'
    ? `& ${psQuote(process.execPath)} ${psQuote(fakeScript)} @args\r\nexit $LASTEXITCODE\r\n`
    : `#!/bin/bash\nexec ${shQuote(process.execPath)} ${shQuote(fakeScript)} "$@"\n`,
)
chmodSync(fakeClaude, 0o755)
// A stand-in for another agent's CLI (Antigravity's `agy`, Codex's `codex`): it records its argv,
// answers `--version`, and writes the session file the real one writes as it starts, under the
// folder its seam names, which the app reads the session's id from. It isn't there to begin with,
// so the app finds Claude Code alone: `installOtherAgent` puts it in place for the checks that
// want a second agent, and `removeOtherAgent` takes it away again.
const agentLog = path.join(scratch, 'agent-calls.txt')
const agentCalls = name => (existsSync(agentLog) ? readFileSync(agentLog, 'utf8').split('\n--\n').filter(Boolean) : [])
  .map(c => c.split('\0').slice(0, -1))
  .filter(c => c[0] === name && c[1] !== '--version')
  .map(c => c.slice(1))
const agyHome = path.join(scratch, 'agy-home')
const fakeAgentScript = path.join(scratch, 'fake-agent.mjs')
writeFileSync(
  fakeAgentScript,
  [
    "import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'",
    "import { randomUUID } from 'node:crypto'",
    "import nodePath from 'node:path'",
    'const [name, ...argv] = process.argv.slice(2)',
    `appendFileSync(${JSON.stringify(agentLog)}, [name, ...argv].map(a => a + '\\0').join('') + '\\n--\\n')`,
    "if (argv[0] === '--version') { console.log(name === 'agy' ? '1.5.28' : 'codex-cli 0.176.0'); process.exit(0) }",
    // Codex's rollout, in the local day's folder, its first line naming the folder it runs in, then
    // a turn in the shapes codex-cli 0.176.0 writes (tests/fixtures/codex-rollout.jsonl): the
    // prompt, a command, the answer, the turn's end. It is the session's transcript too.
    "if (name === 'codex' && argv[0] !== 'resume') {",
    '  const d = new Date()',
    "  const p2 = n => String(n).padStart(2, '0')",
    "  const dir = nodePath.join(process.env.CODEX_HOME, 'sessions', String(d.getFullYear()), p2(d.getMonth() + 1), p2(d.getDate()))",
    '  mkdirSync(dir, { recursive: true })',
    '  const id = randomUUID()',
    "  const at = d.toISOString()",
    "  const done = item => ({ timestamp: at, type: 'event_msg', payload: { type: 'item_completed', turn_id: 't1', item } })",
    '  const lines = [',
    "    { timestamp: at, type: 'session_meta', payload: { id, cwd: process.cwd() } },",
    "    done({ type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: argv.at(-1) }] }),",
    "    done({ type: 'CommandExecution', id: 'exec-1', command: ['/bin/bash', '-lc', 'npm test'], status: 'completed', aggregated_output: 'Tests  3 passed (3)\\n', exit_code: 0 }),",
    "    done({ type: 'AgentMessage', id: 'msg-1', content: [{ type: 'Text', text: 'The tests pass.' }] }),",
    "    { timestamp: at, type: 'event_msg', payload: { type: 'task_complete', turn_id: 't1', duration_ms: 1200 } },",
    '  ]',
    "  writeFileSync(nodePath.join(dir, `rollout-2026-12-10T18-33-59-${id}.jsonl`), lines.map(l => JSON.stringify(l) + '\\n').join(''))",
    "  appendFileSync(" + JSON.stringify(agentLog) + ".replace('calls', 'tokens'), (process.env.CORKBOARD_MCP_TOKEN ?? 'none') + '\\n')",
    '}',
    "if (name === 'agy' && !argv.includes('--conversation')) {",
    "  const dir = nodePath.join(process.env.CORKBOARD_AGY_HOME, 'conversations')",
    '  mkdirSync(dir, { recursive: true })',
    "  writeFileSync(nodePath.join(dir, randomUUID() + '.db'), '')",
    '}',
    "console.log(`FAKE ${name} in ${process.cwd()}`)",
  ].join('\n'),
)
const fakeAgentBin = name => path.join(scratch, process.platform === 'win32' ? `fake-${name}.ps1` : `fake-${name}`)
const installOtherAgent = name => {
  writeFileSync(
    fakeAgentBin(name),
    process.platform === 'win32'
      ? `& ${psQuote(process.execPath)} ${psQuote(fakeAgentScript)} ${name} @args\r\nexit $LASTEXITCODE\r\n`
      : `#!/bin/bash\nexec ${shQuote(process.execPath)} ${shQuote(fakeAgentScript)} ${name} "$@"\n`,
  )
  chmodSync(fakeAgentBin(name), 0o755)
}
const removeOtherAgent = name => rmSync(fakeAgentBin(name), { force: true })
// One Claude turn as the terminal sees it: Claude Code's titles (✳ at its prompt, ◐/◑ flipping
// while it works), then its prompt until Enter, then the cleared title it leaves on exit.
const fakeTurn = path.join(scratch, 'fake-turn.mjs')
writeFileSync(
  fakeTurn,
  [
    "const title = t => process.stdout.write('\\x1b]0;' + t + '\\x07')",
    "title('\\u2733 Claude Code')",
    'let frame = 0',
    "const spin = setInterval(() => title((frame++ % 2 ? '\\u25d1' : '\\u25d0') + ' Fake turn'), 200)",
    'setTimeout(() => {',
    '  clearInterval(spin)',
    "  title('\\u2733 Fake turn')",
    "  console.log('FAKE TURN DONE')",
    "  process.stdin.once('data', () => {",
    "    title('')",
    '    process.exit(0)',
    '  })',
    '}, 3000)',
    '',
  ].join('\n'),
)

// The notification program (set in the app's settings): records each event it gets, one per line,
// as a .cmd on Windows and a shell script elsewhere, the two kinds a person would write.
const notifyLog = path.join(scratch, 'notifications.txt')
const fakeNotify = path.join(scratch, process.platform === 'win32' ? 'fake-notify.cmd' : 'fake-notify')
writeFileSync(
  fakeNotify,
  process.platform === 'win32'
    ? `@echo off\r\n>>"${notifyLog}" echo %CORKBOARD_EVENT% %CORKBOARD_PREVIOUS% %3\r\n`
    : `#!/bin/sh\necho "$CORKBOARD_EVENT $CORKBOARD_PREVIOUS $3" >> '${notifyLog}'\n`,
)
chmodSync(fakeNotify, 0o755)
// The desktop notifications, written to a file rather than shown (CORKBOARD_NOTIFY_LOG).
const noticeLog = path.join(scratch, 'desktop-notices.txt')
const notices = () => (existsSync(noticeLog) ? readFileSync(noticeLog, 'utf8').split(/\r?\n/).filter(Boolean) : [])
const notifications = () => (existsSync(notifyLog) ? readFileSync(notifyLog, 'utf8').split(/\r?\n/).filter(Boolean) : [])

let failures = 0
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failures++
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
/** The card files in a cards folder: not the `.tmp` files the store writes before renaming them. */
const cardFiles = dir => readdirSync(dir).filter(n => n.endsWith('.md'))
/** Their texts, without one renamed or removed between the listing and the read. */
const cardTexts = dir =>
  cardFiles(dir).flatMap(n => {
    try {
      return [readFileSync(path.join(dir, n), 'utf8')]
    } catch {
      return []
    }
  })
/** The app's own dialogs, which hold the window: not the card modal, a dialog over its board only. */
function appDialogs() {
  return page.locator('[role="dialog"][aria-modal="true"]')
}

/** Shows the card modal's Commits tab. */
/** Right-clicks the element and returns the native edit menu's labels ('-' a separator), or null. */
async function editMenuOn(locator) {
  await app.evaluate(() => {
    globalThis.corkboardEditMenu = null
  })
  await locator.click({ button: 'right' })
  return until(() => app.evaluate(() => globalThis.corkboardEditMenu))
}

async function showCommits() {
  await page.locator('.card-modal').getByRole('tab', { name: /^Commits/ }).click()
}

/** Closes the card modal by its button, and waits for it to go. */
async function closeCard() {
  if (!(await page.locator('.card-modal').count())) return
  await page.locator('.card-modal').getByRole('button', { name: 'Close', exact: true }).click()
  await until(async () => (await page.locator('.card-modal').count()) === 0)
}

/** Starts a session from the card modal's Tackle menu: the default agent's place, or another agent's. */
async function tackleIn(place, agent) {
  await page.locator('.card-modal').getByRole('button', { name: 'Tackle in…' }).click()
  const item = label => page.locator('.ctx-menu [role="menuitem"]', { has: page.locator('.ctx-label', { hasText: new RegExp(`^${label}$`) }) })
  if (agent) await item(`With ${agent}`).hover()
  await item(place).last().click()
}

/**
 * The Conversation view of the tackle's session, brought to the front: what the stand-in wrote to
 * its transcript and the bridge check added (the prompt, a sentence, a command and its result, a
 * sentence), then lines the test appends as the session would (two reads, an edit, Markdown, a
 * turn's end, a command waiting for a permission), with the tab's status reported over MCP as the
 * companion mod does. Leaves the session on its Terminal and the board in front, as it found them.
 */
async function checkConversationView(cardId, sessionId, file, { mcpUrl, mcpToken }) {
  await page.locator('.session-row').first().click()
  await until(() => page.locator('.session-view').isVisible())
  const views = page.locator('.session-head').getByRole('tablist', { name: 'Session view' })
  await views.getByRole('tab', { name: 'Conversation' }).click()
  const conv = page.locator('.session-view .conversation')
  const prompt = conv.locator('.ev-prompt')
  check(!!(await until(async () => (await prompt.count()) === 1)), 'the conversation shows what the transcript holds')
  check(
    ((await prompt.locator('button').textContent()) ?? '').includes(`Tackle card ${cardId}`) && (await prompt.locator('pre').count()) === 0,
    `the prompt is folded to its first line (${await prompt.locator('button').textContent()})`,
  )
  await prompt.locator('button').click()
  check(!!(await until(async () => ((await prompt.locator('pre').textContent()) ?? '').includes('corkboard tools'))), 'and opens into the whole prompt')
  await prompt.locator('button').click()
  check(!!(await until(async () => (await prompt.locator('pre').count()) === 0)), 'and folds again')
  // Selected text in the conversation gets the native menu's Copy on a right-click (CORK-233).
  await prompt.locator('button').evaluate(el => window.getSelection().selectAllChildren(el))
  const convMenu = await editMenuOn(prompt.locator('button'))
  check(JSON.stringify(convMenu) === '["Copy"]', `a right-click on text selected in the conversation offers Copy (${JSON.stringify(convMenu)})`)
  await page.evaluate(() => window.getSelection().removeAllRanges())
  const command = conv.locator('.ev-tool[data-tool="bash"]', { hasText: 'npm test' })
  check(
    (await command.locator('.tt').textContent()) === '$ npm test' && ((await command.locator('.tm').textContent()) ?? '').includes('Tests  3 passed (3)'),
    `a command is one line: itself, and how it ended (${await command.locator('.tm').textContent()})`,
  )
  await command.locator('button').click()
  check(!!(await until(async () => (await command.locator('.ev-detail .ln.d-out').allTextContents()).join() === 'Tests  3 passed (3)')), 'which opens into its output')
  check((await conv.locator('.ev-text').allTextContents()).join('|') === 'On it.|The tests pass.', "the agent's text is there, as text")

  // A turn runs: the working line shows while the status says so, until the transcript ends the turn.
  await mcpTool(mcpUrl, mcpToken, 'report_status', { session: sessionId, status: 'working' })
  check(!!(await until(async () => (await conv.locator('.ev-work').count()) === 1)), 'a working line shows while the agent works')
  const line = (n, o) => JSON.stringify({ ...o, uuid: `${sessionId}-${n}`, sessionId }) + '\n'
  const call = (n, id, name, input) => line(n, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } })
  const answer = (n, id, content, toolUseResult) => line(n, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] }, toolUseResult })
  appendFileSync(
    file,
    call(10, 'toolu_read1', 'Read', { file_path: 'src/one.ts' }) +
      answer(11, 'toolu_read1', 'one', { type: 'text', file: { filePath: 'src/one.ts', numLines: 12 } }) +
      call(12, 'toolu_read2', 'Read', { file_path: 'src/two.ts' }) +
      answer(13, 'toolu_read2', 'two', { type: 'text', file: { filePath: 'src/two.ts', numLines: 7 } }) +
      call(30, 'toolu_ls', 'Bash', { command: 'ls src' }) +
      answer(31, 'toolu_ls', 'one.ts\ntwo.ts', { stdout: 'one.ts\ntwo.ts', stderr: '' }) +
      call(14, 'toolu_edit', 'Edit', { file_path: 'src/drill.ts', old_string: 'two', new_string: 'TWO' }) +
      answer(15, 'toolu_edit', 'The file was updated.', { structuredPatch: [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: [' one', '-two', '+TWO', ' three'] }] }) +
      line(16, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Changed it, **in bold**:\n\n- one\n- two' }] } }),
  )
  const run = conv.locator('.ev-run', { hasText: 'Read 2 files and ran 1 command' })
  check(!!(await until(async () => (await run.count()) === 1)), 'what the session writes next shows as it comes, a run of calls as one line')

  // A message sent while the turn runs: queued under the conversation, then the person's line once
  // the turn takes it in (the lines Claude Code writes for one absorbed mid-turn).
  const queue = (operation, extra) => JSON.stringify({ type: 'queue-operation', operation, sessionId, content: 'Also the drill', ...extra }) + '\n'
  // An event of the agent's own scripts is queued in the same lines, and shows nowhere.
  appendFileSync(file, queue('enqueue', { content: '<event kind="repl-eval" at="2026-12-22T02:24:23.861Z" eval="1" ms="48" status="settled"></event>' }) + queue('enqueue'))
  const queuedLine = conv.locator('.ev-user.queued')
  check(
    !!(await until(async () => (await queuedLine.locator('.queued-tag').textContent()) === 'Queued' && ((await queuedLine.textContent()) ?? '').endsWith('Also the drill'))),
    `a message queued while the turn runs shows as queued (${await queuedLine.textContent()})`,
  )
  check((await queuedLine.locator('button.send-now').count()) === 1, 'with a Send now while the agent works')
  appendFileSync(
    file,
    queue('remove', { reason: 'absorbed_mid_turn' }) +
      line(45, { type: 'attachment', attachment: { type: 'queued_command', prompt: 'Also the drill', commandMode: 'prompt', origin: { kind: 'human' } } }),
  )
  check(
    !!(await until(async () => (await queuedLine.count()) === 0 && (await conv.locator('.ev-user:not(.queued)', { hasText: 'Also the drill' }).count()) === 1)),
    "and once the turn takes it in, it is the person's line",
  )

  // A message with a pasted image and pasted text, as Claude Code writes it: the image shows as a
  // thumbnail in place of its `[Image #1]`, the text out of its tags, and a click shows it large.
  const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  appendFileSync(
    file,
    line(46, {
      type: 'user',
      origin: { kind: 'human' },
      message: {
        role: 'user',
        content: [
          { type: 'text', text: '[Image #1]\n\n<pasted_content id="d1">\nLike this picture\n</pasted_content id="d1">\n' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: pixel } },
        ],
      },
    }),
  )
  const pasted = conv.locator('.ev-user', { hasText: 'Like this picture' })
  check(!!(await until(async () => (await pasted.locator('.ev-images .thumb img').count()) === 1)), 'an image pasted into a message shows in it')
  check(((await pasted.textContent()) ?? '').trim() === 'Like this picture', `in place of its name and the paste's tags (${await pasted.textContent()})`)
  await pasted.locator('.thumb').click()
  const lightbox = page.locator('.lightbox')
  check(!!(await until(async () => (await lightbox.locator('img').count()) === 1)), 'and a click shows it full size')
  await page.keyboard.press('Escape')
  check(!!(await until(async () => (await lightbox.count()) === 0)), 'until Escape')
  check((await conv.locator('.ev-tool[data-tool="read"]').count()) === 0, 'its calls folded in it')
  await run.locator('button').first().click()
  const runCalls = run.locator('.ev-run-calls > .ev-tool')
  check(
    !!(await until(async () => (await runCalls.locator('.tt').allTextContents()).join() === 'src/one.ts,src/two.ts,$ ls src')),
    `which opens into each call's line (${(await runCalls.locator('.tt').allTextContents()).join()})`,
  )
  const ls = runCalls.filter({ hasText: 'ls src' })
  await ls.locator('button').click()
  check(!!(await until(async () => (await ls.locator('.ev-detail .ln.d-out').allTextContents()).join() === 'one.ts,two.ts')), 'and a command in it opens into its output, as alone')
  const edit = conv.locator('.ev-tool[data-tool="edit"]')
  check(
    (await edit.locator('.tt').textContent()) === 'Edited src/drill.ts' && (await edit.locator('.tm').textContent()) === '+1 −1',
    `an edit is one line: its file, and the lines added and removed (${await edit.locator('.tm').textContent()})`,
  )
  await edit.locator('button').click()
  check(
    !!(await until(async () => (await edit.locator('.ln.d-del .tx').textContent()) === '-two' && (await edit.locator('.ln.d-add .tx').textContent()) === '+TWO')),
    'which opens into its diff',
  )
  check((await edit.locator('.ln.d-add .no').textContent()) === '2', 'numbered from its hunk')
  const markdown = conv.locator('.ev-text', { hasText: 'Changed it' })
  check((await markdown.locator('strong').textContent()) === 'in bold' && (await markdown.locator('li').count()) === 2, 'the text is Markdown')
  check((await conv.locator('.ev-work').count()) === 1, 'the turn still runs')
  appendFileSync(file, line(17, { type: 'system', subtype: 'turn_duration', durationMs: 4200 }))
  check(!!(await until(async () => (await conv.locator('.ev-work').count()) === 0)), "the working line goes at the turn's end, the status not caught up yet")

  // A permission asked: the call waiting for it says so, with the way to the terminal.
  appendFileSync(file, call(18, 'toolu_push', 'Bash', { command: 'git push' }))
  await mcpTool(mcpUrl, mcpToken, 'report_status', { session: sessionId, status: 'permission' })
  const push = conv.locator('.ev-tool', { hasText: 'git push' })
  check(
    !!(await until(async () => ((await push.getAttribute('class')) ?? '').includes('asking') && ((await push.locator('.ev-asking').textContent()) ?? '').includes('Waiting for your answer'))),
    'a call waiting for a permission says so',
  )
  check((await push.locator('.ev-asking .opts button').count()) === 0, 'with no answer buttons while the terminal shows no menu to match')
  // The stand-in agent's screen from here (not on Windows, where ConPTY stands between the keys and
  // the program): its menus, and what reaches its pty.
  const recording = process.platform !== 'win32'
  const ptyId = await page.evaluate(async id => (await window.corkboard.pty.list()).find(t => t.sessionId === id)?.id, sessionId)
  let asked = push
  if (recording) {
    writeFileSync(ptyScreen, '')
    await page.evaluate(([id, line]) => window.corkboard.pty.write(id, line), [ptyId, `${shQuote(process.execPath)} ${shQuote(ptyRecorder)} ${shQuote(ptyLog)} ${shQuote(ptyScreen)}\r`])
    check(!!(await until(() => existsSync(ptyLog))), 'the stand-in agent takes the terminal')
    // Claude Code's permission menu for the call (as 2.1.332 draws it): the buttons are its options.
    writeFileSync(
      ptyScreen,
      [
        '─'.repeat(60),
        ' Bash command',
        '',
        '   git push',
        '   Push the branch',
        '',
        ' Do you want to proceed?',
        ' ❯ 1. Yes',
        '   2. Yes, and don’t ask again for: git push *',
        '   3. No',
        '',
        ' Esc to cancel · Tab to amend',
      ].join('\n'),
    )
    const options = push.locator('.ev-asking .opts button')
    check(
      !!(await until(async () => (await options.allTextContents()).join('|') === 'Yes|Yes, and don’t ask again for: git push *|No')),
      `the menu on the terminal's screen gives the ask its buttons (${(await options.allTextContents()).join('|')})`,
    )
    await push.locator('.ev-asking .opts').getByRole('button', { name: 'Yes', exact: true }).click()
    check(!!(await until(() => ptyInput() === '1')), `Yes sends the menu's key for it, and nothing else (${JSON.stringify(ptyInput())})`)
    check(!!(await until(async () => (await options.count()) === 0)), 'and the buttons go once it is answered')

    // A question the agent asks with its options (AskUserQuestion): Claude Code writes nothing of it
    // to the transcript until it is answered, so the card comes from the dialog on the screen (as
    // 2.1.332 draws it: tests/fixtures/claude-question-*.txt, cut to the dialog and to this width).
    appendFileSync(file, answer(21, 'toolu_push', '', { stdout: '', stderr: '' }))
    // The session says working all the while, as one whose mod predates its question report does:
    // the dialog opens no permission request (CORK-240). The card shows all the same.
    await mcpTool(mcpUrl, mcpToken, 'report_status', { session: sessionId, status: 'working' })
    const dialog = name => {
      const rows = readFileSync(path.join(appDir, 'tests', 'fixtures', name), 'utf8').split('\n')
      return rows.slice(rows.findIndex(r => r.startsWith('─'))).map(r => r.replace(/─{60,}/, '─'.repeat(60))).join('\n')
    }
    const keysBefore = ptyInput()
    const keys = () => ptyInput().slice(keysBefore.length)
    writeFileSync(ptyScreen, dialog('claude-question-colour.txt'))
    const card = conv.locator('.ev-asked.asking')
    const picks = card.locator('.ev-question .opts button')
    check(
      !!(await until(async () => (await card.locator('.tt').textContent()) === 'Which colour should the button be?' && (await picks.allTextContents()).join('|') === 'Red|Green|Blue')),
      `a question on the screen is a card, its options as buttons (${(await picks.allTextContents()).join('|')})`,
    )
    await card.getByRole('button', { name: 'Green', exact: true }).click()
    check(!!(await until(() => keys() === '2')), `an option sends its digit (${JSON.stringify(keys())})`)
    writeFileSync(ptyScreen, dialog('claude-question-sizes-ticked.txt'))
    check(
      !!(await until(async () => (await picks.allTextContents()).join('|') === '✔Small|Medium|✔Large|Next' && (await card.getByRole('button', { name: 'Small' }).getAttribute('aria-pressed')) === 'true')),
      `the next question's options to tick, ticked as on the screen (${(await picks.allTextContents()).join('|')})`,
    )
    await card.getByRole('button', { name: 'Medium', exact: true }).click()
    check(!!(await until(() => keys() === '22')), 'an option to tick sends its digit')
    await card.getByRole('button', { name: 'Next', exact: true }).click()
    check(!!(await until(() => keys() === '22\x1b[C')), `Next goes on with Right (${JSON.stringify(keys())})`)
    // Answered: the dialog gone, and the call written with its answers.
    writeFileSync(ptyScreen, '')
    const questions = [
      { question: 'Which colour should the button be?', header: 'Colour', multiSelect: false, options: [{ label: 'Red' }, { label: 'Green' }, { label: 'Blue' }] },
      { question: 'Which sizes should it come in?', header: 'Sizes', multiSelect: true, options: [{ label: 'Small' }, { label: 'Medium' }, { label: 'Large' }] },
    ]
    const answers = { 'Which colour should the button be?': 'Green', 'Which sizes should it come in?': 'Small, Medium, Large' }
    appendFileSync(
      file,
      call(22, 'toolu_ask', 'AskUserQuestion', { questions }) + answer(23, 'toolu_ask', 'Your questions have been answered.', { questions, answers, annotations: {} }),
    )
    const askedLine = conv.locator('.ev-asked:not(.asking)')
    check(
      !!(await until(async () => (await card.count()) === 0 && (await askedLine.locator('.ev-head').allTextContents()).join('|') === 'Which colour should the button be?→ Green|Which sizes should it come in?→ Small, Medium, Large')),
      `once answered, its line says each question and its answer (${(await askedLine.locator('.ev-head').allTextContents()).join('|')})`,
    )
    check(keys() === '22\x1b[C', 'and nothing more was sent')

    // A permission dialog with no call in the transcript to show it on (Claude Code 2.1.332 writes
    // a call only once it runs), while the session still says working (CORK-270): the screen alone
    // says the agent waits, as a card at the end of the column, its choices as buttons.
    writeFileSync(
      ptyScreen,
      [
        '─'.repeat(60),
        ' Edit file',
        ' ../memory/notes.md',
        ' This will modify notes.md (outside working directory) via a symlink',
        '',
        ' Do you want to make this edit to notes.md?',
        ' ❯ 1. Yes',
        '   2. No',
        '',
        ' Esc to cancel · Tab to amend',
        // A session with a name has it in a rule under the dialog.
        `${'─'.repeat(30)} CORK-270 Show the ask ─`,
      ].join('\n'),
    )
    const screenAsk = conv.locator('.ev-tool[data-tool="permission"]')
    const screenOptions = screenAsk.locator('.ev-asking .opts button')
    check(
      !!(await until(
        async () =>
          (await screenAsk.locator('.ev-head .tt').textContent()) === 'Edit file' &&
          (await screenAsk.locator('.ev-head .tm').textContent()) === '../memory/notes.md' &&
          (await screenOptions.allTextContents()).join('|') === 'Yes|No',
      )),
      `a dialog the transcript has no call for is a card of its own, its options as buttons (${(await screenOptions.allTextContents()).join('|')})`,
    )
    check((await conv.locator('.ev-work').count()) === 0, 'and the column does not say Working meanwhile')
    check(
      ((await page.locator('.composer .who').textContent()) ?? '').includes('asks for a permission'),
      `nor does the composer (${await page.locator('.composer .who').textContent()})`,
    )
    await screenAsk.getByRole('button', { name: 'Yes', exact: true }).click()
    check(!!(await until(() => keys() === '22\x1b[C1')), `Yes sends the menu's key for it (${JSON.stringify(keys())})`)
    check(!!(await until(async () => (await screenOptions.count()) === 0)), 'and the buttons go once it is answered')
    writeFileSync(ptyScreen, '')
    check(!!(await until(async () => (await screenAsk.count()) === 0)), 'the card goes with the dialog')
    await mcpTool(mcpUrl, mcpToken, 'report_status', { session: sessionId, status: 'permission' })
    const keysSoFar = ptyInput()
    // Another call asks, under a menu that can't be read for sure (the folder trust question has no
    // digits): no button, only the way to the terminal.
    writeFileSync(ptyScreen, [' Is this a project you trust?', '', ' ❯ No, exit', '   Yes, I trust this folder', '', ' Enter to confirm · Esc to cancel'].join('\n'))
    appendFileSync(file, call(20, 'toolu_tags', 'Bash', { command: 'git push --tags' }))
    asked = conv.locator('.ev-tool', { hasText: 'git push --tags' })
    check(!!(await until(async () => ((await asked.getAttribute('class')) ?? '').includes('asking'))), 'the next call asks')
    await new Promise(r => setTimeout(r, 800))
    check(
      (await asked.locator('.ev-asking .opts button').count()) === 0 && (await asked.getByRole('button', { name: 'Answer in the terminal' }).count()) === 1,
      'under a menu it cannot match, only Answer in the terminal shows',
    )
    check(ptyInput() === keysSoFar, 'and no key was sent')
  }
  await asked.getByRole('button', { name: 'Answer in the terminal' }).click()
  check(
    !!(await until(async () => (await conv.count()) === 0 && (await page.locator('.xterm-host:visible').count()) === 1)) &&
      (await views.getByRole('tab', { selected: true }).textContent()) === 'Terminal',
    'Answer in the terminal switches to the Terminal',
  )
  await mcpTool(mcpUrl, mcpToken, 'report_status', { session: sessionId, status: 'ended' })

  // Away and back: the conversation is read again, as it was.
  await views.getByRole('tab', { name: 'Conversation' }).click()
  check(!!(await until(async () => (await conv.locator('.ev-tool[data-tool="edit"]').count()) === 1 && (await conv.locator('.ev-tool.asking').count()) === 0)), 'back from the Terminal, the conversation is all there, the ask gone with the status')
  await views.getByRole('tab', { name: /^Changes/ }).click()
  check(!!(await until(async () => (await page.locator('.session-view .changes').isVisible()) && (await conv.count()) === 0)), 'Changes takes its place')
  await views.getByRole('tab', { name: 'Conversation' }).click()
  check(!!(await until(async () => (await conv.locator('.ev-prompt').count()) === 1 && (await page.locator('.session-view .changes').count()) === 0)), 'and gives it back')
  appendFileSync(file, line(19, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Back again.' }] } }))
  check(!!(await until(async () => (await conv.locator('.ev-text', { hasText: 'Back again.' }).count()) === 1)), 'which follows the transcript again')

  // A subagent in the background: listed in the right gutter's floater from its call to the
  // notification of its end (queued, as one is while a turn runs), a click showing its call.
  const agents = conv.locator('.conv-agents')
  check((await agents.count()) === 0, 'no subagents floater for a session that started none')
  appendFileSync(
    file,
    call(40, 'toolu_agent', 'Agent', { description: 'Survey the drills', subagent_type: 'Explore', run_in_background: true, prompt: 'Look around.' }) +
      answer(41, 'toolu_agent', 'Async agent launched successfully.\nagentId: a1b2c3', {
        isAsync: true,
        status: 'async_launched',
        agentId: 'a1b2c3',
        description: 'Survey the drills',
        resolvedModel: 'claude-opus-5-5',
      }),
  )
  const agentsSum = agents.locator('.conv-agents-sum')
  check(!!(await until(async () => ((await agentsSum.textContent()) ?? '').includes('1 running'))), `a subagent shows in the floater, running (${await agentsSum.textContent()})`)
  check(
    ((await conv.locator('.ev-tool[data-call="toolu_agent"] .tm').textContent()) ?? '').includes('In the background'),
    "its call's line says it went to the background",
  )
  appendFileSync(
    file,
    JSON.stringify({
      type: 'queue-operation',
      operation: 'enqueue',
      timestamp: new Date().toISOString(),
      sessionId,
      content: '<task-notification>\n<task-id>a1b2c3</task-id>\n<status>completed</status>\n<summary>Agent "Survey the drills" finished</summary>\n<usage><tool_uses>6</tool_uses><duration_ms>65000</duration_ms></usage>\n</task-notification>',
    }) + '\n',
  )
  check(!!(await until(async () => ((await agentsSum.textContent()) ?? '').includes('1 done'))), `and done once its notification comes (${await agentsSum.textContent()})`)
  if ((await agents.locator('.conv-agents-head').getAttribute('aria-expanded')) !== 'true') await agents.locator('.conv-agents-head').click()
  const agentRow = agents.locator('.conv-agent[data-call="toolu_agent"]')
  check(((await agentRow.textContent()) ?? '').includes('1m 05s · Explore · 6 tools'), `its line says how long, its type and its calls (${await agentRow.textContent()})`)
  await agentRow.click()
  check(!!(await until(async () => ((await conv.locator('.ev-tool[data-call="toolu_agent"]').getAttribute('class')) ?? '').includes('revealed'))), 'a click on it shows its call')
  // None at work: the floater goes after a few seconds, and the next one brings it back alone.
  check(!!(await until(async () => (await agents.count()) === 0)), 'the floater goes once no subagent is at work')
  appendFileSync(file, call(42, 'toolu_agent2', 'Agent', { description: 'Count the drills', subagent_type: 'Explore', prompt: 'Count them.' }))
  check(
    !!(await until(async () => ((await agentsSum.textContent()) ?? '').includes('1 running'))) && !((await agentsSum.textContent()) ?? '').includes('done'),
    `a new subagent brings it back, listing only the new one (${await agentsSum.textContent()})`,
  )
  appendFileSync(file, answer(43, 'toolu_agent2', 'Twelve drills.', { status: 'completed', agentId: 'd4e5', agentType: 'Explore', totalDurationMs: 9_000, totalToolUseCount: 2 }))
  check(!!(await until(async () => (await agents.count()) === 0)), 'and it goes again once that one is done')

  // The composer at the foot: off while the terminal is at its shell, as far as the status says.
  const composer = conv.locator('.composer')
  const box = composer.getByRole('textbox')
  check(
    !!(await until(async () => (await box.isDisabled()) && ((await composer.locator('.why').textContent()) ?? '').includes('shell'))),
    `the composer is off, saying why, while the agent isn't running (${await composer.locator('.row').textContent()})`,
  )
  await mcpTool(mcpUrl, mcpToken, 'report_status', { session: sessionId, status: 'waiting' })
  check(
    !!(await until(async () => (await box.isEnabled()) && ((await composer.locator('.who').textContent()) ?? '') === 'Claude Code · waiting for you')),
    `and on with the agent and its status once it runs (${await composer.locator('.who').textContent()})`,
  )
  if (recording) {
    const before = ptyInput()
    const sent = () => ptyInput().slice(before.length)
    // What the Files check named in it (`@rover.txt`) goes first.
    await box.fill('')
    await box.click()
    await page.keyboard.type('fix the tests')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('then push')
    check((await box.inputValue()) === 'fix the tests\nthen push' && sent() === '', 'Shift+Enter makes a new line, and nothing is sent yet')
    await page.keyboard.press('Enter')
    check(
      !!(await until(() => sent() === '\x1b[200~fix the tests\nthen push\x1b[201~\r')) && (await box.inputValue()) === '',
      `Enter sends it as a bracketed paste, then Enter (${JSON.stringify(sent())})`,
    )
    await page.keyboard.press('Escape')
    check(!!(await until(() => sent().endsWith('\r\x1b'))), 'Esc reaches the agent as ESC')
    // While the agent works, an empty box's button stops it (ESC); typed text makes it Send again.
    const button = composer.locator('button.send')
    check((await button.getAttribute('aria-label')) === 'Send', 'the button sends while the agent waits')
    await mcpTool(mcpUrl, mcpToken, 'report_status', { session: sessionId, status: 'working' })
    check(!!(await until(async () => (await button.getAttribute('aria-label')) === 'Stop')), 'and stops it while it works, the box empty')
    await button.click()
    check(!!(await until(() => sent().endsWith('\r\x1b\x1b'))), 'a click on Stop sends ESC')
    // Send now on the queue: ESC, then Enter once the transcript says Claude Code took the queue
    // back into its box (its `popAll`), not with the ESC, where it would be Alt+Enter.
    appendFileSync(file, queue('enqueue', { content: 'Sooner' }))
    const sendNow = conv.locator('.ev-user.queued button.send-now')
    check(!!(await until(async () => (await sendNow.count()) === 1)), 'a queued message offers Send now')
    await sendNow.click()
    check(!!(await until(() => sent().endsWith('\x1b\x1b\x1b'))), `Send now interrupts the agent (${JSON.stringify(sent())})`)
    check((await sendNow.count()) === 0, 'and is gone while it sends')
    appendFileSync(file, queue('popAll', { content: 'Sooner' }))
    check(!!(await until(() => sent().endsWith('\x1b\x1b\x1b\r'))), `then Enter, once the queue is back in the box (${JSON.stringify(sent())})`)
    await box.click()
    await page.keyboard.type('x')
    check(!!(await until(async () => (await button.getAttribute('aria-label')) === 'Send')), 'with something typed, it sends again (to queue it)')
    await page.keyboard.press('Backspace')
    await mcpTool(mcpUrl, mcpToken, 'report_status', { session: sessionId, status: 'waiting' })
    check(!!(await until(async () => (await button.getAttribute('aria-label')) === 'Send')), 'and once the agent waits')
    // That turn's end showed a desktop notice: the notices check further on counts only its own.
    writeFileSync(noticeLog, '')
    await page.keyboard.press('Shift+Tab')
    check(!!(await until(() => sent().endsWith('\r\x1b[Z'))), 'Shift+Tab as its key')
    // The mode: the transcript's until the screen shows one, then the footer's, which a switch
    // reaches at once (Claude Code 2.1.332's footer under its prompt box).
    const mode = composer.locator('.mode')
    appendFileSync(file, JSON.stringify({ type: 'permission-mode', permissionMode: 'plan', sessionId }) + '\n')
    check(!!(await until(async () => (await mode.textContent()) === 'plan mode')), `the composer shows the transcript's mode (${await mode.textContent()})`)
    const footer = words => writeFileSync(ptyScreen, ['─'.repeat(60), '❯ ', '─'.repeat(60), `  ${words} · ← 1 agent`].join('\n'))
    footer('⏸ manual mode on · ? for shortcuts')
    check(!!(await until(async () => (await mode.textContent()) === 'manual mode')), `then the one the terminal's footer shows (${await mode.textContent()})`)
    await box.click()
    await page.keyboard.press('Shift+Tab')
    check(!!(await until(() => sent().endsWith('\x1b[Z\x1b[Z'))), 'Shift+Tab switches it')
    footer('⏵⏵ accept edits on (shift+tab to cycle)')
    check(!!(await until(async () => (await mode.textContent()) === 'accept edits')), `and the new mode shows as the footer changes (${await mode.textContent()})`)
    await mode.click()
    check(!!(await until(() => sent().endsWith('\x1b[Z\x1b[Z\x1b[Z'))), 'a click on the mode switches it too')
    // The prompt Claude Code suggests after a turn, faint in its empty box (2.1.332): the
    // composer's placeholder, which Tab takes into the box; typed text in the box is none.
    const promptBox = row => writeFileSync(ptyScreen, ['─'.repeat(60) + ' CORK-1 ─', row, '─'.repeat(60), '  ⏵⏵ accept edits on (shift+tab to cycle)'].join('\n'))
    promptBox('❯ \x1b[2mDo step 2\x1b[22m')
    check(!!(await until(async () => (await box.getAttribute('placeholder')) === 'Do step 2')), `a dim suggestion is the composer's placeholder (${await box.getAttribute('placeholder')})`)
    const beforeTab = sent()
    await box.click()
    await page.keyboard.press('Tab')
    check((await box.inputValue()) === 'Do step 2' && sent() === beforeTab, `Tab fills the box with it and sends nothing (${await box.inputValue()})`)
    await box.fill('')
    promptBox('❯ \x1b[38;2;153;153;153mNow push the branch\x1b[39m')
    check(!!(await until(async () => (await box.getAttribute('placeholder')) === 'Now push the branch')), 'so is one drawn in a grey of true colours')
    promptBox('❯ typed by hand')
    check(!!(await until(async () => (await box.getAttribute('placeholder')) === 'Reply to Claude Code')), 'and text typed in the terminal is no suggestion')
    // The model and its effort, from the replies: none until one names them, then the latest.
    const model = composer.locator('.model')
    check((await model.count()) === 0, 'no model shows before a reply names one')
    const reply = (n, m, effort) => line(n, { type: 'assistant', message: { role: 'assistant', model: m, content: [{ type: 'text', text: `Reply ${n}.` }] }, effort })
    appendFileSync(file, reply(30, 'claude-sonnet-4-5-20250929', 'medium'))
    check(!!(await until(async () => (await model.textContent()) === 'Sonnet 4.5 · medium effort')), `the model and its effort show once a reply names them (${await model.textContent()})`)
    appendFileSync(file, reply(31, 'claude-opus-5-5', 'high'))
    check(!!(await until(async () => (await model.textContent()) === 'Opus 5.5 · high effort')), `and follow a /model and an /effort (${await model.textContent()})`)
    // An image pasted: written where the agent reads it, shown as a thumbnail, and sent as its
    // path on a line of the message's paste, which Claude Code turns into an image of the message.
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64')
    const pasteImage = () =>
      box.evaluate((el, b64) => {
        const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0))
        const data = new DataTransfer()
        data.items.add(new File([bytes], 'shot.png', { type: 'image/png' }))
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
      }, png.toString('base64'))
    const thumbs = composer.locator('.attached .thumb')
    await pasteImage()
    check(!!(await until(async () => (await thumbs.count()) === 1)), 'a pasted image shows as a thumbnail in the composer')
    await thumbs.getByRole('button', { name: 'Remove the image' }).click()
    check(!!(await until(async () => (await thumbs.count()) === 0)), 'and its × takes it off before sending')
    await pasteImage()
    check(!!(await until(async () => (await thumbs.count()) === 1)), 'pasted again')
    const attachedFile = path.join(attachDir, createHash('sha256').update(png).digest('hex').slice(0, 16) + '.png')
    check(existsSync(attachedFile) && readFileSync(attachedFile).equals(png), `the image is written for the agent (${attachedFile})`)
    const before2 = sent()
    await box.click()
    await page.keyboard.type('what is this')
    await page.keyboard.press('Enter')
    check(
      !!(await until(() => sent().slice(before2.length) === `\x1b[200~what is this\n${attachedFile}\x1b[201~\r`)) && (await thumbs.count()) === 0,
      `Enter sends the text and the image's path as one paste, then Enter (${JSON.stringify(sent().slice(before2.length))})`,
    )
    await box.click()
    const beforeSlash = sent()
    await page.keyboard.press('/')
    check(
      !!(await until(async () => sent().slice(beforeSlash.length) === '/' && (await conv.count()) === 0)) && (await views.getByRole('tab', { selected: true }).textContent()) === 'Terminal',
      'a leading / goes to the agent, and the Terminal comes to finish the command',
    )
    await page.evaluate(id => window.corkboard.pty.write(id, '\x03'), ptyId)
    await mcpTool(mcpUrl, mcpToken, 'report_status', { session: sessionId, status: 'ended' })
  }
  await views.getByRole('tab', { name: 'Terminal' }).click()
  check(!!(await until(async () => (await conv.count()) === 0 && (await page.locator('.xterm-host:visible').count()) === 1)), 'Terminal brings the terminal back')
  await toBoards()
  await until(() => page.locator('.session-view').isHidden())
}

/**
 * The board in the tackle's Conversation view: the dropdown of its cards at the top of the column,
 * and the card's moves among the conversation's lines, by time. The card is moved by hand in its
 * file (as an agent without the board tools would) between two lines the session writes, then back
 * to Done by the board tools; a card adopted and released over MCP gets a line each, and the
 * dropdown follows. Ends on a click on the card in the dropdown: the card modal over the board, the
 * session behind it.
 */
async function checkConversationCards(cardId, sessionId, file, { mcpUrl, mcpToken, boardKey }) {
  const cardFile = path.join(root, MAIN.path, 'cards', `${cardId}.md`)
  await page.locator('.session-row').first().click()
  await until(() => page.locator('.session-view').isVisible())
  const views = page.locator('.session-head').getByRole('tablist', { name: 'Session view' })
  await views.getByRole('tab', { name: 'Conversation' }).click()
  const conv = page.locator('.session-view .conversation')
  const bar = conv.locator('.conv-cards')
  const inBar = id => bar.locator(`.conv-card[data-card="${id}"]`)
  const head = bar.locator('.conv-cards-head')
  check(!!(await until(() => head.isVisible())), 'the conversation shows the dropdown of its cards')
  check(((await head.textContent()) ?? '').startsWith(cardId), `its header names the one card by its id and title (${await head.textContent()})`)
  check(!(await inBar(cardId).isVisible()) && (await head.getAttribute('aria-expanded')) === 'false', 'its list hidden until the header is clicked')
  await head.click()
  check(!!(await until(async () => await inBar(cardId).isVisible())), 'a click on the header opens the list')
  check(!!(await until(async () => ((await inBar(cardId).textContent()) ?? '').includes('· Done'))), `the list names the session's card and its list (${await inBar(cardId).textContent()})`)
  check(((await bar.locator('.conv-card').first().textContent()) ?? '').startsWith(cardId), 'by its id')
  await page.keyboard.press('Escape')
  check(!!(await until(async () => !(await inBar(cardId).isVisible()))), 'Escape closes it')
  await head.click()
  await until(() => inBar(cardId).isVisible())
  await conv.locator('.conv-scroll').click({ position: { x: 5, y: 5 } })
  check(!!(await until(async () => !(await inBar(cardId).isVisible()))), 'and so does a click outside it')

  // A line the session writes, the card moved by hand, then another line: the move goes between.
  const said = (n, text) =>
    JSON.stringify({ type: 'assistant', uuid: `${sessionId}-${n}`, sessionId, timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text }] } }) + '\n'
  appendFileSync(file, said(30, 'Taking the card back to fix it.'))
  check(!!(await until(async () => (await conv.locator('.ev-text', { hasText: 'Taking the card back' }).count()) === 1)), 'the session says something')
  writeFileSync(cardFile, readFileSync(cardFile, 'utf8').replace(/^list: done$/m, 'list: tofix'))
  const handMove = conv.locator(`.ev-move[data-card="${cardId}"]`, { hasText: 'To fix' }).filter({ hasText: 'moved from' })
  check(!!(await until(async () => (await handMove.count()) === 1)), 'a card moved by hand in its file shows as a line of the conversation')
  check(
    new RegExp(`^${cardId} .+ moved from Done → To fix$`).test(((await handMove.textContent()) ?? '').replace(/\s+/g, ' ').trim()),
    `the line names the card, its list before and after (${await handMove.textContent()})`,
  )
  await sleep(20)
  appendFileSync(file, said(31, 'Fixed: the card can go back.'))
  check(!!(await until(async () => (await conv.locator('.ev-text', { hasText: 'Fixed: the card' }).count()) === 1)), 'and something more')
  const order = await conv.locator('.conv-col > *').evaluateAll(els =>
    els.map(e => (e.classList.contains('ev-move') ? `move:${e.textContent}` : e.classList.contains('ev-text') ? `text:${e.textContent}` : '')),
  )
  const at = pred => order.findIndex(pred)
  const before = at(l => l.startsWith('text:Taking the card back'))
  const move = at(l => l.startsWith('move:') && l.includes('To fix'))
  const after = at(l => l.startsWith('text:Fixed: the card'))
  check(before >= 0 && before < move && move < after, `the move is in order, between the two lines (${before}, ${move}, ${after})`)
  check(!!(await until(async () => ((await inBar(cardId).textContent()) ?? '').includes('· To fix'))), 'the bar follows the card to its list')

  // Back to Done, by the board tools.
  await mcpTool(mcpUrl, mcpToken, 'move_card', { id: cardId, list: 'done' })
  check(!!(await until(() => /^list: done$/m.test(readFileSync(cardFile, 'utf8')))), 'the board tools move the card back to the done list')
  check(!!(await until(async () => ((await inBar(cardId).textContent()) ?? '').includes('· Done'))), 'the bar shows it there')
  check(!!(await until(async () => (await conv.locator(`.ev-move[data-card="${cardId}"]`, { hasText: 'To fix' }).filter({ hasText: /To fix\s*→\s*Done/ }).count()) === 1)), 'and so does a line')
  check(!(await bar.getByRole('button', { name: /Move .*to Done|Open card/ }).count()), 'the bar has no buttons but its header and its cards')

  // A card adopted through the board tools, then let go of: the bar and a line show each.
  const other = (await mcpTool(mcpUrl, mcpToken, 'search_cards', { board: boardKey, list: 'done' })).cards.find(c => c.id !== cardId)
  await mcpTool(mcpUrl, mcpToken, 'adopt_card', { session: sessionId, id: other.id })
  check(!!(await until(async () => (await inBar(other.id).count()) === 1)), `the bar shows a card the session adopts (${other.id})`)
  const adoptLine = conv.locator(`.ev-move[data-move="adopt"][data-card="${other.id}"]`)
  check(!!(await until(async () => (await adoptLine.count()) === 1)), 'and a line says it joined the session')
  check(((await adoptLine.textContent()) ?? '').includes(other.title) && ((await adoptLine.textContent()) ?? '').includes('Done'), `with its title and list (${await adoptLine.textContent()})`)
  await mcpTool(mcpUrl, mcpToken, 'release_card', { session: sessionId, id: other.id })
  check(!!(await until(async () => (await inBar(other.id).count()) === 0 && (await conv.locator(`.ev-move[data-move="release"][data-card="${other.id}"]`).count()) === 1)), 'released, it leaves the bar, and a line says so')

  await shot('25-conversation-cards')
  await checkManyCards(cardId, sessionId, { mcpUrl, mcpToken, boardKey })
  // A click on a card in the list: the card modal, over its board.
  if (!(await inBar(cardId).isVisible())) await head.click()
  await inBar(cardId).click()
  check(
    !!(await until(async () => (await page.locator('.session-view').isHidden()) && ((await page.locator('.card-modal .card-id').textContent()) ?? '').trim() === cardId)),
    'a click on a card in the list shows the card modal over its board',
  )
}

/**
 * A session holding many cards (adopted through the board tools): its name folds to the first and
 * a count, its header's chips to the first and `+n`, and its Conversation view's cards dropdown is
 * headed by a count, at the top of the column on a narrow window and in the conversation's top left
 * corner on a wide one. The cards are let go of again at the end, and the window put back to its
 * size.
 */
async function checkManyCards(cardId, sessionId, { mcpUrl, mcpToken, boardKey }) {
  const conv = page.locator('.session-view .conversation')
  const bar = conv.locator('.conv-cards')
  const others = (await mcpTool(mcpUrl, mcpToken, 'search_cards', { board: boardKey })).cards.filter(c => c.id !== cardId).slice(0, 5).map(c => c.id)
  check(others.length === 5, `the board has five more cards to adopt (${others})`)
  for (const id of others) await mcpTool(mcpUrl, mcpToken, 'adopt_card', { session: sessionId, id })
  check(!!(await until(async () => (await bar.locator('.conv-card').count()) === 6)), `the bar holds all six cards (${await bar.locator('.conv-card').count()})`)

  // The name, in the side panel, the tab and the header: the first card and a count.
  const folded = `${cardId} +5`
  const row = page.locator('.session-row').first()
  check(!!(await until(async () => (await row.locator('.term-title').textContent()) === folded)), `the side panel folds the name (${await row.locator('.term-title').textContent()})`)
  check(((await row.getAttribute('title')) ?? '').includes(`Cards: ${[cardId, ...others].join(' ')}`), 'with every card in its tooltip')
  check((await page.locator('.agent-tab.active .tab-title').textContent()) === folded, `and so does its tab (${await page.locator('.agent-tab.active .tab-title').textContent()})`)
  const head = page.locator('.session-view .session-head')
  check((await head.locator('.session-title').textContent()) === folded, `and the header (${await head.locator('.session-title').textContent()})`)

  // The header's chips: the first card, then +5 with the rest in a menu.
  const chips = head.locator('.session-card')
  check((await chips.count()) === 2 && ((await chips.first().textContent()) ?? '').endsWith(cardId), `the header shows the first card (${await chips.allTextContents()})`)
  const more = head.locator('.session-more')
  check((await more.textContent()) === '+5', `then +5 (${await more.textContent()})`)
  await more.click()
  const menuItems = page.locator('.ctx-menu [role="menuitem"] .ctx-label')
  check(!!(await until(async () => (await menuItems.allTextContents()).join() === others.join())), `+5 opens the other cards in a menu (${await menuItems.allTextContents()})`)
  await page.keyboard.press('Escape')
  await page.locator('.ctx-menu').waitFor({ state: 'detached' })

  // A narrow window: a header line at the top of the column, which opens the list under it.
  const drop = bar.locator('.conv-cards-head')
  const list = bar.locator('.conv-cards-list')
  const col = conv.locator('.conv-col')
  check(!!(await until(() => drop.isVisible())), 'on a narrow window the dropdown shows its header')
  check(/^6 cards · \d+ done\s*▾$/.test(((await drop.textContent()) ?? '').trim()), `counting the cards and those done (${await drop.textContent()})`)
  check(!(await bar.locator('.conv-card').first().isVisible()), 'its cards hidden')
  const lineHeight = (await bar.boundingBox()).height
  check(lineHeight < 60, `one line high (${lineHeight}px)`)
  const narrowBar = await bar.boundingBox()
  const narrowCol = await col.boundingBox()
  check(Math.abs(narrowBar.x - narrowCol.x) < 12 && Math.abs(narrowBar.width - narrowCol.width) < 12 && narrowBar.y + narrowBar.height <= (await conv.locator('.conv-scroll').boundingBox()).y + 1, `at the top of the column, as wide, above the lines it scrolls (${JSON.stringify(narrowBar)} vs ${JSON.stringify(narrowCol)})`)
  await drop.click()
  check(!!(await until(async () => (await bar.locator('.conv-card').nth(5).isVisible()) && (await drop.getAttribute('aria-expanded')) === 'true')), 'a click opens the full list')
  check(Math.abs((await col.boundingBox()).y - narrowCol.y) < 1, 'dropping over the conversation, not pushing it down')
  await drop.click()
  check(!!(await until(async () => !(await bar.locator('.conv-card').first().isVisible()))), 'and another closes it again')

  // A wide window: the conversation's top left corner, clear of the column.
  await page.setViewportSize({ width: 2000, height: 940 }).catch(() => {})
  const area = await conv.boundingBox()
  const corner = async () => {
    const h = await bar.boundingBox()
    return !!h && h.x - area.x >= 4 && h.x - area.x <= 20 && h.y - area.y >= 4 && h.y - area.y <= 20
  }
  check(!!(await until(corner)), `on a wide window the header sits at the conversation's top left corner (${JSON.stringify(await bar.boundingBox())} in ${JSON.stringify(area)})`)
  const c = await col.boundingBox()
  const h = await bar.boundingBox()
  check(!!h && !!c && h.x + h.width <= c.x && h.width < 260, `narrow, left of the column (${JSON.stringify(h)} vs ${JSON.stringify(c)})`)
  check(!(await bar.locator('.conv-card').first().isVisible()), 'its list hidden until the header is clicked')
  check(((await drop.textContent()) ?? '').startsWith('6 cards'), `headed by the count (${await drop.textContent()})`)
  await shot('25b-conversation-cards-closed')
  await drop.click()
  check(!!(await until(async () => await bar.locator('.conv-card').nth(5).isVisible())), 'a click opens the list under it')
  const l = await list.boundingBox()
  check(!!l && l.y >= h.y + h.height && l.x + l.width <= c.x, `under the header, clear of the column (${JSON.stringify(l)} vs ${JSON.stringify(c)})`)
  await conv.locator('.conv-scroll').evaluate(el => (el.scrollTop = el.scrollHeight))
  const scrolled = await bar.boundingBox()
  check(!!scrolled && Math.abs(scrolled.y - h.y) < 1 && Math.abs(scrolled.x - h.x) < 1, `it stays in its corner as the conversation scrolls (${JSON.stringify(scrolled)} vs ${JSON.stringify(h)})`)
  await shot('25c-conversation-cards-open')
  await drop.click()
  check(!!(await until(async () => !(await bar.locator('.conv-card').first().isVisible()))), 'and another click closes it')
  await page.setViewportSize({ width: 1500, height: 940 }).catch(() => {})

  for (const id of others) await mcpTool(mcpUrl, mcpToken, 'release_card', { session: sessionId, id })
  check(!!(await until(async () => (await bar.locator('.conv-card').count()) === 1 && ((await drop.textContent()) ?? '').startsWith(cardId))), 'let go of, the bar holds the one card again, named in its header')
}

/**
 * The Changes view of the tackle's session, in front: the stand-in `claude` changes nothing, so the
 * test works in the scratch code repo as a session would (a commit, then an edit and a new file),
 * checks each scope and a diff, and puts the repo back as it was.
 */
async function checkChangesView(cardId) {
  const gitHere = (...args) => execFileSync('git', args, { cwd: codeRepo, encoding: 'utf8', env: { ...process.env, ...gitIdentity } })
  const base = gitHere('rev-parse', 'HEAD').trim()
  const card = readFileSync(path.join(root, MAIN.path, 'cards', `${cardId}.md`), 'utf8')
  check(/^    bases:$/m.test(card) && card.includes(`: ${base}`), "the session's entry on its card records HEAD as its base")
  const views = page.locator('.session-head').getByRole('tablist', { name: 'Session view' })
  const tabs = await views.getByRole('tab').allTextContents()
  check(
    tabs.length === 4 && tabs[0] === 'Conversation' && /^Changes\d*$/.test(tabs[1]) && tabs[2] === 'Files' && tabs[3] === 'Terminal',
    `an agent's session switches between its Conversation, its Changes, its Files and its Terminal (${tabs})`,
  )
  // What the test left in the repo before: the switch counts it too.
  const before = gitHere('status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean).length
  writeFileSync(path.join(codeRepo, 'drill.txt'), 'one\ntwo\nthree\n')
  gitHere('add', 'drill.txt')
  gitHere('commit', '-q', '-m', 'Note the drill sounds')
  const short = gitHere('rev-parse', '--short', 'HEAD').trim()
  writeFileSync(path.join(codeRepo, 'drill.txt'), 'one\nTWO\nthree\n')
  writeFileSync(path.join(codeRepo, 'notes.md'), 'a\nb\n')
  try {
    await views.getByRole('tab', { name: /^Changes/ }).click()
    const changes = page.locator('.session-view .changes')
    check(!!(await until(async () => (await changes.isVisible()) && (await page.locator('.session-view .terminal-body').isHidden()))), 'Changes shows in place of the terminal')
    const scopes = changes.getByRole('tablist', { name: 'Scope' })
    const fileRow = name => changes.locator('.ch-file', { hasText: name })
    check(
      !!(await until(async () => (await fileRow('drill.txt').count()) === 1 && (await fileRow('notes.md').count()) === 1, 10000)),
      `uncommitted: the edited file and the new one, with no commit to wake it (${await changes.locator('.ch-files').textContent().catch(() => '')})`,
    )
    check((await scopes.getByRole('tab', { selected: true }).textContent())?.startsWith('Uncommitted') ?? false, 'it opens on what is uncommitted')
    check((await fileRow('drill.txt').locator('.ch-nums').textContent()) === '+1 −1' && (await fileRow('notes.md').locator('.ch-status').textContent()) === 'U', 'each with its lines added and removed, the new one untracked')
    await fileRow('drill.txt').click()
    const diff = changes.locator('.ch-diff')
    // Monaco's diff editor: each side's lines, as the view draws them (its spaces are no-break ones).
    const side = which => diff.locator(`.monaco-diff-editor .editor.${which} .view-lines`).textContent().then(t => (t ?? '').replace(/\u00a0/g, ' '), () => '')
    check(
      !!(await until(async () => (await side('original')) === 'onetwothree' && (await side('modified')) === 'oneTWOthree', 15000)),
      `the diff of the file picked, in a diff editor: HEAD's text beside the working tree's (${await side('original')} | ${await side('modified')})`,
    )
    // The marks come once Monaco has worked the diff out, a moment after the text.
    check(
      !!(await until(async () => (await diff.locator('.editor.original .line-delete').count()) >= 1 && (await diff.locator('.editor.modified .line-insert').count()) >= 1)),
      'the line changed marked on both sides',
    )
    check((await diff.locator('.monaco-diff-editor.side-by-side').count()) === 1, 'side by side to begin with')
    await diff.getByRole('tab', { name: 'Inline' }).click()
    check(!!(await until(async () => (await diff.locator('.monaco-diff-editor.side-by-side').count()) === 0)), 'Inline puts the two in one column')
    await diff.getByRole('tab', { name: 'Side by side' }).click()
    check(!!(await until(async () => (await diff.locator('.monaco-diff-editor.side-by-side').count()) === 1)), 'and Side by side back beside each other')
    // The uncommitted side is the file on disk: an edit there, then Ctrl+S, writes it.
    check(((await diff.locator('.ch-diff-hint').textContent()) ?? '').includes('Editable'), 'the uncommitted side says it can be edited')
    await diff.locator('.editor.modified .view-lines').click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type('four')
    check(!!(await until(async () => ((await diff.locator('.ch-diff-hint').textContent()) ?? '').includes('Not saved'))), 'an edit there is not saved yet, and says so')
    await shot('07g-changes-diff')
    await page.keyboard.press('ControlOrMeta+s')
    check(!!(await until(() => readFileSync(path.join(codeRepo, 'drill.txt'), 'utf8') === 'one\nTWO\nthree\nfour')), `Ctrl+S there saves the file (${JSON.stringify(readFileSync(path.join(codeRepo, 'drill.txt'), 'utf8'))})`)
    check(!!(await until(async () => (await side('modified')) === 'oneTWOthreefour' && (await fileRow('drill.txt').locator('.ch-nums').textContent()) === '+2 −1')), 'and the view follows: its diff and its count')
    writeFileSync(path.join(codeRepo, 'drill.txt'), 'one\nTWO\nthree\n')
    check(!!(await until(async () => (await side('modified')) === 'oneTWOthree')), 'a change on disk shows in the diff at once')
    await scopes.getByRole('tab', { name: short }).click()
    check(
      !!(await until(async () => (await changes.locator('.ch-commit').textContent())?.includes('Note the drill sounds') && (await changes.locator('.ch-file').count()) === 1)),
      'a commit since the base: its subject, and the file it added',
    )
    check(!!(await until(async () => (await side('original')) === '' && (await side('modified')) === 'onetwothree')), 'its diff, as it was committed: nothing before it')
    check(!!(await until(async () => !((await diff.locator('.ch-diff-hint').count()) > 0))), "a commit's diff is read only")
    await scopes.getByRole('tab', { name: /^Whole branch vs / }).click()
    check(
      !!(await until(async () => (await fileRow('drill.txt').locator('.ch-status').textContent()) === 'A' && (await fileRow('notes.md').count()) === 1)),
      'the whole branch: the working tree against the base, committed or not',
    )
    check(!!(await until(async () => (await side('original')) === '' && (await side('modified')) === 'oneTWOthree')), 'its diff runs from the base to the file as it is now')
    check((await views.getByRole('tab', { name: /^Changes/ }).textContent()) === `Changes${before + 3}`, `the switch counts the changes (${await views.getByRole('tab', { name: /^Changes/ }).textContent()})`)
    await views.getByRole('tab', { name: 'Terminal' }).click()
    check(!!(await until(async () => (await changes.count()) === 0 && (await page.locator('.xterm-host:visible').count()) === 1)), 'Terminal brings the terminal back')
  } finally {
    gitHere('reset', '-q', '--hard', base)
    rmSync(path.join(codeRepo, 'notes.md'), { force: true })
  }
}

/**
 * The Files view and Ctrl+P, with the tackle's session in front (left on its Terminal): a file of
 * the scratch code repo found by name and opened in the session's Files view, edited and saved,
 * followed when it changes on disk, a conflict with unsaved edits answered, named in the session's
 * prompt; then, from the board, opened in the project's Files tab. Leaves the session in front on
 * its Terminal, as it found it.
 */
async function checkFilesView(tackleBar) {
  const file = path.join(codeRepo, 'rover.txt')
  const deep = path.join(codeRepo, 'deep.md')
  const parts = path.join(codeRepo, 'parts')
  writeFileSync(file, 'wheels: 6\n')
  mkdirSync(parts, { recursive: true })
  writeFileSync(path.join(parts, 'wheel.txt'), 'spokes: 12\n')
  const views = page.locator('.session-head').getByRole('tablist', { name: 'Session view' })
  const picker = page.locator('.file-picker')
  const editorText = scope => page.locator(`${scope} .files-monaco .view-lines`).textContent().then(t => (t ?? '').replace(/\u00a0/g, ' '))
  const openByName = async (name, keys = 'Enter', shotName) => {
    await page.keyboard.press('Control+p')
    await picker.waitFor()
    await picker.getByRole('combobox').fill(name)
    await until(async () => (await picker.locator('.search-result.selected').textContent())?.includes(name))
    if (shotName) await shot(shotName)
    await page.keyboard.press(keys)
  }
  try {
    // The terminal keeps Ctrl+P (a shell's previous line): pressed there, no picker.
    await page.locator('.xterm-host:visible').click()
    await page.keyboard.press('Control+p')
    await page.waitForTimeout(200)
    check((await picker.count()) === 0, 'Ctrl+P in a terminal is left to the terminal')
    // The shell took it as its previous line: Ctrl+C leaves that line, for the checks that type there.
    await page.keyboard.press('Control+c')
    await page.locator('.session-head .session-title').click()
    await openByName('rover', 'Enter', '07a-file-picker')
    check(
      !!(await until(async () => (await views.getByRole('tab', { selected: true }).textContent()) === 'Files' && (await page.locator('.session-view .files-tab.on').textContent())?.includes('rover.txt'))),
      "Ctrl+P finds a file of the session's folder by name, and Enter opens it in the session's Files view",
    )
    check(!!(await until(async () => (await editorText('.session-view')).includes('wheels: 6'), 15000)), `the editor shows the file (${await editorText('.session-view').catch(() => '')})`)
    await page.locator('.session-view .files-monaco .view-lines').click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type('tyres: 4')
    check(!!(await until(() => page.locator('.session-view .files-tab.on.unsaved').count().then(n => n === 1))), 'an edit marks the file as not saved')
    await page.keyboard.press('ControlOrMeta+s')
    check(
      !!(await until(async () => readFileSync(file, 'utf8') === 'wheels: 6\ntyres: 4' && (await page.locator('.session-view .files-tab.unsaved').count()) === 0)),
      `Ctrl+S saves it to disk, and the mark goes (${JSON.stringify(readFileSync(file, 'utf8'))})`,
    )
    await shot('07b-files-view')
    // The agent rewrites the file: with nothing unsaved, the editor takes it.
    writeFileSync(file, 'wheels: 8\ntyres: 4')
    check(!!(await until(async () => (await editorText('.session-view')).includes('wheels: 8'))), 'a change on disk shows in the editor when nothing is unsaved')
    // An edit, then a change on disk: the edits stay, and a bar asks.
    await page.locator('.session-view .files-monaco .view-lines').click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type(' (spare)')
    writeFileSync(file, 'wheels: 4\n')
    const bar = page.locator('.session-view .files-note.conflict')
    check(!!(await until(() => bar.isVisible())), 'a change on disk under unsaved edits asks which to keep')
    check((await editorText('.session-view')).includes('(spare)'), 'and the edits stay meanwhile')
    await bar.getByRole('button', { name: 'Show the diff' }).click()
    check(!!(await until(() => page.locator('.session-view .files-diff .monaco-diff-editor').isVisible())), 'Show the diff puts the disk and the edits side by side')
    await shot('07c-files-conflict')
    await bar.getByRole('button', { name: 'Take theirs' }).click()
    check(
      !!(await until(async () => (await editorText('.session-view')).includes('wheels: 4') && (await bar.count()) === 0 && (await page.locator('.session-view .files-tab.unsaved').count()) === 0)),
      "Take theirs puts the disk's text in the editor, saved",
    )
    check(readFileSync(file, 'utf8') === 'wheels: 4\n', 'and leaves the file as it is on disk')
    // The file tree beside the editor: the file shown lit, a folder opened, a file in it opened.
    const tree = page.locator('.session-view .files-tree')
    check(!!(await until(async () => (await tree.locator('.tree-row.lit').textContent()) === 'rover.txt')), 'the file tree lights the file the editor shows')
    const folderRow = tree.locator('.tree-row.folder[data-path="parts"]')
    check((await folderRow.getAttribute('aria-expanded')) === 'false' && (await tree.locator('[data-path="parts/wheel.txt"]').count()) === 0, 'a folder of the tree starts shut')
    await folderRow.click()
    check(!!(await until(() => tree.locator('[data-path="parts/wheel.txt"]').isVisible())), 'a click on a folder opens it')
    await tree.locator('[data-path="parts/wheel.txt"]').click()
    check(
      !!(await until(async () => (await page.locator('.session-view .files-tab.on').textContent())?.includes('wheel.txt') && (await editorText('.session-view')).includes('spokes: 12'))),
      'a click on a file of the tree opens it in the editor',
    )
    check((await tree.locator('.tree-row.lit').getAttribute('data-path')) === 'parts/wheel.txt', 'and lights it there')
    await shot('07g-file-tree')
    await page.locator('.session-view .files-tree-toggle').click()
    check(!!(await until(async () => (await tree.count()) === 0)), 'the Tree button hides the tree')
    await page.locator('.session-view .files-tree-toggle').click()
    check(!!(await until(() => tree.isVisible())), 'and shows it again')
    await page.locator('.session-view .files-tab.on .files-tab-close').click()
    // Ctrl+Shift+F: the files' text searched, and a line found opened where it is.
    writeFileSync(deep, `${Array.from({ length: 90 }, (_, i) => (i === 69 ? 'the buried rover key' : `line ${i + 1}`)).join('\n')}\n`)
    const grep = page.locator('.grep-picker')
    await page.keyboard.press('Control+Shift+F')
    await grep.waitFor()
    await grep.getByRole('combobox').fill('buried ROVER')
    check(!!(await until(async () => (await grep.locator('.grep-line').count()) === 1)), 'Ctrl+Shift+F finds a line by its text, in any case')
    check(
      (await grep.locator('.grep-file-name').textContent()) === 'deep.md' &&
        (await grep.locator('.grep-line .grep-no').textContent()) === '70' &&
        (await grep.locator('.grep-line mark').textContent()) === 'buried rover',
      `under its file, with its number and the match lit (${await grep.locator('.search-results').textContent()})`,
    )
    await grep.getByRole('button', { name: 'Match case (Alt+C)' }).click()
    check(!!(await until(async () => (await grep.locator('.search-none').textContent().catch(() => ''))?.includes('Nothing found'))), 'Match case finds it no more')
    await page.keyboard.press('Alt+c')
    check(!!(await until(async () => (await grep.locator('.grep-line').count()) === 1)), 'Alt+C turns it off again')
    await shot('07e-find-in-files')
    await page.keyboard.press('Enter')
    check(
      !!(await until(async () => (await page.locator('.session-view .files-tab.on').textContent())?.includes('deep.md') && (await editorText('.session-view')).includes('the buried rover key'))),
      `Enter opens the file in the Files view, at that line (${await page.locator('.session-view .files-tab.on').textContent().catch(() => '')}: ${(await editorText('.session-view').catch(() => '')).slice(0, 80)})`,
    )
    await shot('07f-found-line')
    await page.keyboard.press('Control+Shift+F')
    await grep.waitFor()
    check((await grep.getByRole('combobox').inputValue()) === 'buried ROVER', 'the search opens again on the last query')
    await until(async () => (await grep.locator('.grep-line').count()) === 1)
    await page.keyboard.press('Control+Enter')
    // Ctrl+Enter names the file in the session's prompt: its Conversation box.
    await openByName('rover', 'Control+Enter')
    await views.getByRole('tab', { name: 'Conversation' }).click()
    const box = page.locator('.session-view').getByRole('textbox', { name: /^Message to / })
    check(!!(await until(async () => (await box.inputValue()).includes('@rover.txt'))), `Ctrl+Enter puts @rover.txt in the session's message (${await box.inputValue().catch(() => '')})`)
    check((await box.inputValue()).includes('@deep.md#L70'), `and a line found, as @deep.md#L70 (${await box.inputValue()})`)
    // The box is off until the agent runs: the Conversation check empties it once it is on.
    // From the board, Ctrl+P opens the file in the project's Files tab, beside its board's tab.
    await tackleBar.locator('.tab').first().click()
    await until(() => page.locator('.session-view').isHidden())
    await openByName('rover')
    const filesTab = tackleBar.locator('.files-tab-button')
    check(
      !!(await until(async () => (await filesTab.getAttribute('class'))?.includes('active') && (await page.locator('.files-page').isVisible()))),
      "with no session in front, Ctrl+P opens the file in the project's Files tab, which fills the main area",
    )
    check(!!(await until(async () => (await editorText('.files-page')).includes('wheels: 4'), 15000)), 'over the main checkout of the board\'s code repo')
    check(
      (await tackleBar.locator('.tab, .agent-tab').evaluateAll(els => els.map(el => (el.classList.contains('files-tab-button') ? 'files' : el.className.split(' ')[0])))).join(' ') === 'tab files agent-tab',
      "the Files tab sits right after its project's board tab",
    )
    await shot('07d-files-tab')
    await filesTab.getByRole('button', { name: 'Close the Files tab' }).click()
    check(!!(await until(async () => (await filesTab.count()) === 0 && (await page.locator('.files-page').count()) === 0)), 'closing the Files tab brings the board back')
  } finally {
    rmSync(file, { force: true })
    rmSync(deep, { force: true })
    rmSync(parts, { recursive: true, force: true })
    await page.locator(`.agent-tab`).first().click()
    await views.getByRole('tab', { name: 'Terminal' }).click()
  }
}

/**
 * Where a window's board ends against its status bar: the bottom of the list's last item once its
 * column is scrolled to the end (`list` given), of the board pane, of the view in front, of the
 * selection bar (0 with none), and the status bar's top and the window's height.
 */
async function boardEnds(p, list) {
  return p.evaluate(list => {
    const bottom = sel => document.querySelector(sel)?.getBoundingClientRect().bottom ?? 0
    const out = { bar: document.querySelector('.status-bar').getBoundingClientRect().top, window: innerHeight, pane: bottom('.board-pane') }
    out.view = bottom('.board-pane .kanban-wrap') || bottom('.board-pane .map-view') || bottom('.board-pane .table-view')
    out.selection = bottom('.selection-bar')
    if (list) {
      const body = document.querySelector(`.kanban > .column[data-list="${list}"] > .column-body`)
      out.scrolls = body.scrollHeight > body.clientHeight
      body.scrollTop = body.scrollHeight
      out.last = body.lastElementChild.getBoundingClientRect().bottom
    }
    for (const k of Object.keys(out)) if (typeof out[k] === 'number') out[k] = Math.round(out[k] * 10) / 10
    return out
  }, list)
}

async function until(fn, ms = 6000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) return v
    await sleep(100)
  }
}

// The app's MCP server listens on a port free right now (CORKBOARD_MCP_PORT), never on the
// installed app's or a dev build's own.
// A free port below the range the system hands outgoing connections (Linux: 32768 and up): a port
// it handed out here (listen on 0) could go to a git or Playwright connection before the app
// starts, and the server would then fall back to another.
const freePort = port =>
  new Promise(resolve => {
    const probe = net.createServer().once('error', () => resolve(false))
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)))
  })
let mcpPort = 0
for (let tries = 0; !mcpPort && tries < 50; tries++) {
  const port = 20000 + Math.floor(Math.random() * 10000)
  if (await freePort(port)) mcpPort = port
}
if (!mcpPort) throw new Error('No free port for the MCP server between 20000 and 30000')
/** One JSON-RPC call to the MCP server, as a session's Claude Code makes it. */
let rpcId = 0
async function mcpCall(url, token, method, params = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  })
  const text = await res.text()
  let json
  try {
    json = JSON.parse(text)
  } catch {
    json = undefined
  }
  return { status: res.status, json }
}
/** A tool's answer: its JSON, or its error text. */
async function mcpTool(url, token, name, args) {
  const { json } = await mcpCall(url, token, 'tools/call', { name, arguments: args })
  const text = json?.result?.content?.[0]?.text ?? ''
  if (json?.result?.isError) return { error: text }
  return JSON.parse(text)
}

const packaged = process.env.CORKBOARD_E2E_EXECUTABLE
// The personal account's .claude.json (CORKBOARD_CLAUDE_JSON), where Claude Code keeps the folders
// it trusts: none to begin with, so the first terminal tackle offers to trust the board repo.
const claudeJson = path.join(scratch, 'claude.json')
writeFileSync(claudeJson, JSON.stringify({ projects: {} }))
// The work account's config folder the settings are given; the app starts with no account folder
// of its own, as a personal session's environment then shows none.
const workClaudeDir = path.join(scratch, 'claude-work')
// Nor with a variable that would sign every session in ahead of the folders (the settings warn).
// Nor with a dev server's address, as in a terminal of an app started by `npm run dev`: the built
// renderer is what is tested, not whatever that server serves.
const {
  CLAUDE_CONFIG_DIR: _ownConfigDir,
  ANTHROPIC_API_KEY: _key,
  ANTHROPIC_AUTH_TOKEN: _token,
  CLAUDE_CODE_OAUTH_TOKEN: _oauth,
  ELECTRON_RENDERER_URL: _devServer,
  ...appEnv
} = process.env
// Launched twice: the second time checks what this machine remembers (the side panel's order and
// its rail) after a quit.
const launchApp = () => electron.launch({
  // The app folder, as `npm start` and the launcher run it: Electron then reads package.json (its
  // name and version) and starts its main, out/main/index.js.
  ...(packaged ? { executablePath: path.resolve(packaged), args: [] } : { args: [appDir] }),
  cwd: appDir,
  env: {
    ...appEnv,
    CORKBOARD_ROOT: root,
    CORKBOARD_USER_DATA: path.join(scratch, 'profile'),
    CORKBOARD_HIDDEN: process.env.CORKBOARD_HIDDEN ?? '1',
    CORKBOARD_COMMIT_DELAY_MS: '600',
    CORKBOARD_SYNC_INTERVAL_MS: '0',
    CORKBOARD_CLAUDE_BIN: fakeClaude,
    CORKBOARD_AGY_BIN: fakeAgentBin('agy'),
    CORKBOARD_AGY_HOME: agyHome,
    CORKBOARD_CODEX_BIN: fakeAgentBin('codex'),
    CODEX_HOME: path.join(scratch, 'codex-home'),
    CORKBOARD_SESSION_POLL_MS: '200',
    CORKBOARD_MOD_DIR: standInMod,
    CORKBOARD_MCP_PORT: String(mcpPort),
    // The settings' Browse… for the notification program answers the stand-in.
    CORKBOARD_PICK_FILE: fakeNotify,
    CORKBOARD_NOTIFY_LOG: noticeLog,
    // The web pages a click would open are written to a file.
    CORKBOARD_OPEN_URL_LOG: urlLog,
    // Where the rich view looks for a session's transcript, which the stand-in `claude` writes.
    CORKBOARD_TRANSCRIPTS_DIR: transcriptsDir,
    CORKBOARD_ATTACH_DIR: attachDir,
    CORKBOARD_CLAUDE_JSON: claudeJson,
    // Never looks for Corkboard updates, even as a packaged app.
    CORKBOARD_UPDATES: '0',
    ...gitIdentity,
  },
})
const app = await launchApp()
// The main process's own output (git failures and the like), saved beside the screenshots.
const mainLog = []
app.process().stdout?.on('data', d => mainLog.push(String(d)))
app.process().stderr?.on('data', d => mainLog.push(String(d)))
const page = await app.firstWindow()
page.on('pageerror', e => {
  console.log('PAGE ERROR', e.message)
  failures++
})
page.on('console', m => m.type() === 'error' && console.log('console.error:', m.text()))
await page.setViewportSize({ width: 1500, height: 940 }).catch(() => {})
const shot = async name => page.screenshot({ path: path.join(shots, `${name}.png`) })
/** The settings window's section by its id (`agents`, `colours`, `repos`…), from its nav. */
const settingsSection = async id => {
  await page.getByRole('dialog').locator(`.set-nav [data-section="${id}"]`).click()
  await page.getByRole('dialog').locator(`.set-nav [data-section="${id}"][aria-current="page"]`).waitFor()
}
/** The settings window's heading: the section on show. */
const settingsHeading = () => page.getByRole('dialog').getByRole('heading', { level: 2 }).textContent()

/** The fixture's project, as the app names it: the one MAIN is the main board of. */
let mainProject
/** MAIN's board key. */
const mainKey = () => `${mainProject}:${MAIN.path}`
/**
 * Shows MAIN in front: a click on its project's row, which opens the project's main board (and
 * takes the main area back from a session). A project has one tab, so MAIN has no tab of its own
 * to click while another of its boards is in it.
 */
const showMain = async () => {
  // Folded to its rail, the side panel has the project's mark in place of its row.
  if (await page.locator('.sidebar.rail').count()) await page.locator(`.rail-mark[data-project="${mainProject}"]`).click()
  else await page.locator(`.project[data-project="${mainProject}"] .project-row`).first().click()
  await until(async () => (await page.locator('.tab.active').getAttribute('title').catch(() => '')) === mainKey())
  await page.locator('.board-pane').waitFor()
}

/** A shell in a project (MAIN's unless named), from its menu's *New terminal*: it comes to the front. */
const newShell = async (project = mainProject) => {
  await page.locator(`.project[data-project="${project}"] .project-row`).first().click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'New terminal' }).click()
}

/** Whether a session fills that window's main area, its tab the one lit; else a board does. */
const sessionInFront = async p => (await p.locator('.session-view').isVisible()) && (await p.locator('.agent-tab.active').count()) === 1
/** Whether a board fills that window's main area (or its empty state): no session's tab is lit. */
const boardInFront = async p => (await p.locator('.session-view').isHidden()) && (await p.locator('.agent-tab.active').count()) === 0
/** A project's row of the tab bar: its board's tab, then its sessions'. */
const tabRow = project => page.locator(`.tabbar .tab-row[data-project="${project}"]`)
/** Which row of the tab bar each project tab is on: its project's own (`row`), or the last one, of the projects with no session. */
const tabPlaces = () =>
  page.locator('.tabbar .tab').evaluateAll(els => els.map(el => ({ project: el.dataset.project, row: el.closest('.tab-row').dataset.project ?? null })))
/** Back from a session in front to the board whose tab was lit last, as Ctrl+` goes. */
const toBoards = async () => {
  if (await sessionInFront(page)) await page.keyboard.press('Control+Backquote')
  await page.locator('.board-pane, .empty-state').first().waitFor()
}

/**
 * Back from the session in front to the board. A session started from the board (a tackle, a
 * discussion) comes to the front in its place.
 */
const backToBoard = async () => {
  await toBoards()
  await page.locator('.board-pane').waitFor()
}

/** A menu item by its label alone: the *Boards* menu indents a child board's with em spaces. */
const itemNamed = label =>
  page.locator('.ctx-menu [role="menuitem"]').filter({ has: page.locator('.ctx-label', { hasText: new RegExp(`^[\\s\u2003]*${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) })
/**
 * Opens a board of the project in front by its title, from *Boards ▾* in the board header: the
 * side panel lists sessions, not boards.
 */
const openBoard = async title => {
  await backToBoard()
  // A board just written on disk comes into the menu once the tree is read again: ask again.
  await until(async () => {
    await page.locator('.board-head .boards-button').click()
    if (await itemNamed(title).count()) return true
    await page.keyboard.press('Escape')
    return false
  })
  await itemNamed(title).first().click()
  await until(async () => (await page.locator('.board-crumbs h2').textContent().catch(() => '')) === title)
}
/** A board's own menu: the board opened, a right-click on its title in the header. */
const boardMenuOf = async title => {
  await openBoard(title)
  await page.locator('.board-crumbs h2').click({ button: 'right' })
}

let quitCard
/** The side panel's order as the first run left it, for the restart to check. */
let rememberedOrder
try {
  // ---- the tree and tabs ----
  await page.getByRole('treeitem').first().waitFor()
  mainProject = await page.locator('.project[data-project]').first().getAttribute('data-project')
  // The project's main board (the first top-level one by title, project.json naming none) is the
  // project's row. The side panel lists sessions under a project, not its boards.
  check((await page.locator('.sidebar .tree-row').count()) === 0, 'the side panel lists no boards under the project')
  const projectRow = page.locator('.project-row').first()
  const projectTwisty = projectRow.locator('.twisty')
  check(
    (await projectTwisty.getAttribute('class')).includes('hidden') && !(await projectTwisty.isVisible()),
    'a project with no session shows no arrow: there is nothing to fold',
  )
  check((await page.locator('.sidebar-foot').textContent()).includes('Claude Code') === false, "the side panel's foot no longer shows Claude Code's version")
  const { version } = JSON.parse(readFileSync(path.join(appDir, 'package.json'), 'utf8'))
  const updateLine = page.locator('.update-line.update-off')
  await until(async () => (await updateLine.count()) === 1)
  const versionLine = await updateLine.textContent().catch(() => 'no line')
  check(versionLine === `Corkboard ${version}`, `the side panel shows the version, with updates off (${versionLine})`)

  await projectRow.click()
  await page.locator('.column').first().waitFor()
  check(((await page.locator('.tab.active').getAttribute('title')) ?? '').endsWith(`:${MAIN.path}`), `a click on the project opens its main board, ${MAIN.title}`)
  check((await projectRow.getAttribute('class')).includes('active'), "the project's row shows its main board is in front")
  const columns = await page.locator('.column-title').allTextContents()
  check(columns[0] === 'To do' && columns.includes('Next up') && columns.includes('Done'), `kanban columns: ${columns.join(' | ')}`)
  const done = page.locator('.column[data-list="done"]')
  check((await done.locator('.card').count()) === 60 && (await done.getByText(/Show all/).count()) === 1, 'Done column capped at 60 with a Show all')
  // No list names a sort: the done list goes by last update, the others by their positions.
  const firstCard = list => page.locator(`.column[data-list="${list}"] .card`).first().getAttribute('data-card')
  check((await firstCard('done')) === COMMITTED, `the done list shows its last updated card first (${await firstCard('done')})`)
  check((await firstCard('todo')) === `${MAIN.key}-1`, `the other lists keep their cards in their positions (${await firstCard('todo')})`)
  check((await page.locator('.divider-card').count()) > 0, 'dashes cards draw as dividers')
  // A divider is still one 2 px line, in the middle of a grab area about 16 px tall that a hover
  // fills; a right-click near its edge opens its menu.
  const grabDivider = page.locator('.divider-card').first()
  const grabLook = () =>
    grabDivider.evaluate(el => {
      const box = el.getBoundingClientRect()
      const line = el.querySelector('span')
      const r = line.getBoundingClientRect()
      return {
        height: box.height,
        line: getComputedStyle(line).borderTopWidth,
        lineHeight: r.height,
        middle: Math.abs(r.y + r.height / 2 - (box.y + box.height / 2)),
        fill: getComputedStyle(el).backgroundColor,
        cursor: getComputedStyle(el).cursor,
      }
    })
  const grabRest = await grabLook()
  check(
    grabRest.height >= 15.5 && grabRest.line === '2px' && grabRest.lineHeight === 2 && grabRest.middle <= 1 && grabRest.cursor === 'grab',
    `a divider's grab area is about 16 px around its 2 px line (${JSON.stringify(grabRest)})`,
  )
  await grabDivider.scrollIntoViewIfNeeded()
  const grabBox = await grabDivider.boundingBox()
  await page.mouse.move(grabBox.x + grabBox.width / 2, grabBox.y + 2)
  const grabHover = await grabLook()
  check(grabHover.fill !== grabRest.fill, `a hover fills the divider's area (${grabRest.fill} → ${grabHover.fill})`)
  await page.mouse.click(grabBox.x + grabBox.width / 2, grabBox.y + 2, { button: 'right' })
  check((await page.locator('.ctx-menu').count()) === 1, "a right-click at the area's edge opens the divider's menu")
  await page.keyboard.press('Escape')
  await page.locator('.ctx-menu').waitFor({ state: 'detached' })
  // Grabbed by that edge, it drags (the card tray comes up); Escape puts it back.
  await page.mouse.move(grabBox.x + grabBox.width / 2, grabBox.y + 2)
  await page.mouse.down()
  await page.mouse.move(grabBox.x + grabBox.width / 2 + 20, grabBox.y + 30, { steps: 6 })
  check(!!(await page.locator('.drag-tray.up').waitFor({ timeout: 3000 }).then(() => true, () => false)), 'a divider grabbed at the edge of its area drags')
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await page.locator('.drag-tray.up').waitFor({ state: 'detached' })
  // A list as tall as the board runs into the window's bottom edge (no terminal panel under the
  // board any more); a short one keeps its rounded bottom.
  const meetsBottom = async () => {
    const list = await done.boundingBox()
    const main = await page.locator('.workspace').boundingBox()
    return Math.abs(list.y + list.height - (main.y + main.height)) <= 1
  }
  check((await until(async () => (await done.getAttribute('class')).includes('full'))) && (await meetsBottom()), "a long list meets the window's bottom edge")
  check((await page.locator('.terminal-panel').count()) === 0, 'there is no terminal panel under the board')
  const shortList = page.locator('.column[data-list]:not(.full)').first()
  check(
    (await shortList.count()) === 1 && (await shortList.evaluate(el => getComputedStyle(el).borderBottomLeftRadius)) !== '0px',
    'a short list keeps its rounded bottom',
  )
  // The board's sideways scrollbar, laid over its bottom edge, still scrolls it.
  await page.setViewportSize({ width: 900, height: 940 }).catch(() => {})
  const boardBar = page.locator('.kanban-scrollbar')
  check(await until(() => boardBar.isVisible()), 'a board wider than the window shows its sideways scrollbar')
  await boardBar.evaluate(el => (el.scrollLeft = 200))
  check(await until(async () => (await page.locator('.kanban').evaluate(el => el.scrollLeft)) === 200), 'the sideways scrollbar scrolls the board')
  await page.locator('.kanban').evaluate(el => (el.scrollLeft = 0))
  await page.setViewportSize({ width: 1500, height: 940 }).catch(() => {})
  await shot('01-kanban')

  // ---- child boards in the flow: a preview of each among the lists ----
  const flowOrder = () =>
    page.locator('.kanban > .column[data-list], .kanban > .board-preview').evaluateAll(els => els.map(e => e.dataset.list ?? `@${e.dataset.board}`))
  await page.locator('.kanban > .board-preview').first().waitFor()
  const flowAtStart = await flowOrder()
  const lastList = flowAtStart.findLastIndex(k => !k.startsWith('@'))
  const previewKeys = flowAtStart.filter(k => k.startsWith('@'))
  check(
    previewKeys.length === CHILDREN.length && flowAtStart.findIndex(k => k.startsWith('@')) > lastList,
    `with no flow in board.json, the child boards come after the lists (${flowAtStart.join(', ')})`,
  )
  const story = page.locator(`.board-preview[data-board$=":${STORY.path}"]`)
  const storyLists = await story.locator('.preview-list').evaluateAll(els => els.map(e => e.dataset.list))
  check(storyLists.join() === 'threads,crew,places', `a preview stacks its board's lists (${storyLists.join(', ')})`)
  const places = story.locator(`.preview-list[data-list="${STORY.folded}"]`)
  check(
    (await places.getAttribute('class')).includes('folded') && (await places.locator('.card').count()) === 0,
    'the list that completes its cards starts folded',
  )
  check((await story.locator('.preview-list[data-list="threads"] .card.mini').count()) === 4, "the others show their cards, as cards, narrower")
  const storyFace = await story.locator('.preview-list[data-list="threads"] .card').first().evaluate(el => ({
    id: !!el.querySelector('.card-id'),
    width: el.getBoundingClientRect().width,
  }))
  const boardFace = await page.locator('.column[data-list="todo"] .card').first().evaluate(el => el.getBoundingClientRect().width)
  check(storyFace.id && storyFace.width < boardFace, `a preview's card has the board's face, narrower (${Math.round(storyFace.width)} < ${Math.round(boardFace)} px)`)
  await places.locator('.preview-fold').click()
  check(!!(await until(async () => (await places.locator('.card').count()) === 2)), 'its caret unfolds it')
  await story.scrollIntoViewIfNeeded()
  await shot('01-flow')
  const factions = story.locator('.board-card')
  check(
    (await factions.count()) === 1 && (await factions.textContent()).includes(FACTIONS.title) && (await factions.textContent()).includes('1 list · 2 cards'),
    `a child's child is one card: its title, lists and cards (${await factions.textContent()})`,
  )

  // A card dragged out of a preview's list into one of the board's, and back into another list of
  // the preview: its file moves between the boards' folders each time.
  const loreCard = `${STORY.key}-1`
  const dragTo = async (from, to) => {
    await from.scrollIntoViewIfNeeded()
    const a = await from.boundingBox()
    await page.mouse.move(a.x + 30, a.y + 10)
    await page.mouse.down()
    await page.mouse.move(a.x + 40, a.y + 20, { steps: 4 })
    await to.scrollIntoViewIfNeeded()
    const b = await to.boundingBox()
    await page.mouse.move(b.x + 40, b.y + b.height / 2, { steps: 20 })
    await sleep(100)
    await page.mouse.up()
    await sleep(150)
  }
  const nextUp = page.locator('.column[data-list="next"] .column-body')
  await dragTo(story.locator(`.card[data-card="${loreCard}"]`), nextUp)
  const outOf = await until(() => {
    const file = path.join(root, MAIN.path, 'cards', `${loreCard}.md`)
    return existsSync(file) && readFileSync(file, 'utf8').includes('list: next')
  })
  check(outOf && !existsSync(path.join(root, STORY.path, 'cards', `${loreCard}.md`)), `a card dragged out of the preview moves to the board (${loreCard} into Next up)`)
  check(!!(await until(async () => (await nextUp.locator(`.card[data-card="${loreCard}"]`).count()) === 1)), 'and shows in its list')
  await dragTo(nextUp.locator(`.card[data-card="${loreCard}"]`), story.locator('.preview-list[data-list="crew"]'))
  const into = await until(() => {
    const file = path.join(root, STORY.path, 'cards', `${loreCard}.md`)
    return existsSync(file) && readFileSync(file, 'utf8').includes('list: crew')
  })
  check(into && !existsSync(path.join(root, MAIN.path, 'cards', `${loreCard}.md`)), `a card dragged into a preview's list moves to that board and list (${loreCard} into Crew)`)
  check(!!(await until(async () => (await story.locator(`.preview-list[data-list="crew"] .card[data-card="${loreCard}"]`).count()) === 1)), 'and shows there')

  // A preview dragged by its header moves along the flow: board.json gets `children`, its lists
  // still written in the flow's order for an older build.
  const performance = page.locator(`.board-preview[data-board$=":${PERFORMANCE.path}"]`)
  const thoughtsHead = page.locator('.column[data-list="thoughts"] .column-head')
  await performance.locator('.preview-head').scrollIntoViewIfNeeded()
  const ph = await performance.locator('.preview-head').boundingBox()
  await page.mouse.move(ph.x + ph.width - 30, ph.y + ph.height / 2)
  await page.mouse.down()
  await page.mouse.move(ph.x + ph.width - 40, ph.y + 20, { steps: 4 })
  const th = await thoughtsHead.boundingBox()
  await page.mouse.move(th.x + 10, th.y + 20, { steps: 20 })
  await sleep(150)
  await page.mouse.up()
  await sleep(150)
  const mainBoardJson = () => JSON.parse(readFileSync(path.join(root, MAIN.path, 'board.json'), 'utf8'))
  const children = await until(() => {
    const keys = (mainBoardJson().children ?? []).map(e => e.list ?? `board:${e.board}`)
    return keys.indexOf('board:performance') >= 0 && keys.indexOf('board:performance') < keys.indexOf('thoughts') ? keys : null
  })
  check(!!children, `dragging a preview's header before a list writes the flow (${children?.join(', ')})`)
  const lists = mainBoardJson().lists.map(l => l.id)
  check(lists.join() === children?.filter(k => !k.startsWith('board:')).join(), `and lists in its order (${lists.join(', ')})`)
  const flowNow = await flowOrder()
  check(flowNow.findIndex(k => k.endsWith(`:${PERFORMANCE.path}`)) < flowNow.indexOf('thoughts'), `and the board shows it (${flowNow.join(', ')})`)

  // The header opens the board, its lists stretching from the preview's to their places.
  await story.locator('.preview-open').click()
  check(!!(await until(async () => ((await page.locator('.tab.active').getAttribute('title')) ?? '').endsWith(`:${STORY.path}`))), "a click on a preview's header opens its board")
  const stretched = await page.locator('.kanban > .column').first().evaluate(el => el.getAnimations().length)
  check(stretched > 0, `its lists stretch into place (${stretched} animation)`)
  const storyColumns = await page.locator('.kanban > .column[data-list]').evaluateAll(els => els.map(e => e.dataset.list))
  check(storyColumns.join() === 'threads,crew,places', `the board shows its lists (${storyColumns.join(', ')})`)
  check((await page.locator('.kanban > .board-preview .board-card').count()) === 0 && (await page.locator(`.kanban > .board-preview[data-board$=":${FACTIONS.path}"]`).count()) === 1, 'its own child board is a preview there')
  // A list's title opens the board scrolled to that list, when the window is too narrow to show it.
  await projectRow.click()
  await story.waitFor()
  await page.setViewportSize({ width: 760, height: 940 }).catch(() => {})
  await story.locator(`.preview-list[data-list="${STORY.folded}"] .preview-list-title`).click()
  check(!!(await until(async () => ((await page.locator('.tab.active').getAttribute('title')) ?? '').endsWith(`:${STORY.path}`))), "a click on a preview's list title opens its board")
  const scrolledTo = await until(async () => {
    const at = await page.locator('.kanban').evaluate((el, list) => {
      if (el.getAnimations({ subtree: true }).length) return null
      const box = el.getBoundingClientRect()
      const col = [...el.querySelectorAll(':scope > .column[data-list]')].find(c => c.dataset.list === list)?.getBoundingClientRect()
      return col && { scroll: el.scrollLeft, inView: col.left >= box.left - 1 && col.right <= box.right + 1 }
    }, STORY.folded)
    return at?.inView ? at : null
  })
  check(!!scrolledTo && scrolledTo.scroll > 0, `scrolled to that list (${JSON.stringify(scrolledTo)})`)
  await page.setViewportSize({ width: 1500, height: 940 }).catch(() => {})

  // Its table lists its cards and its child board's, with a filter for the boards.
  await page.getByRole('tab', { name: 'Table', exact: true }).click()
  await page.locator('.table-view tbody tr').first().waitFor()
  const tableIds = await page.locator('.table-view tbody tr').evaluateAll(rows => rows.map(r => r.dataset.card))
  check(tableIds.some(id => id.startsWith(`${FACTIONS.key}-`)) && tableIds.some(id => id.startsWith(`${STORY.key}-`)), `the table lists the board's cards and its child board's (${tableIds.length})`)
  await page.locator('.table-boards').getByRole('button', { name: FACTIONS.title }).click()
  const onlyFactions = await page.locator('.table-view tbody tr').evaluateAll(rows => rows.map(r => r.dataset.card))
  check(onlyFactions.length === 2 && onlyFactions.every(id => id.startsWith(`${FACTIONS.key}-`)), `the board filter lists one board's cards (${onlyFactions.join(', ')})`)
  // Its map nests the child board as a backdrop.
  await page.getByRole('tab', { name: 'Map', exact: true }).click()
  check(!!(await until(async () => (await page.locator(`.map-board[data-board$=":${FACTIONS.path}"]`).count()) === 1)), 'the map nests the child board as a backdrop')
  check(!!(await until(async () => (await page.locator('.map-node', { hasText: `${FACTIONS.key}-1` }).count()) === 1)), 'with its cards in it')
  await page.getByRole('tab', { name: 'Board', exact: true }).click()
  await projectRow.click()
  await page.locator('.kanban > .board-preview').first().waitFor()

  // Another board of the project, map view: it takes the project's tab, the only tab it has.
  const mainTabText = (await page.locator('.tab.active').textContent()) ?? ''
  check((await page.locator('.tab.active .tab-sub').count()) === 0, `on the main board, the tab names the project alone (${mainTabText})`)
  // The header's Boards ▾ lists every board of the project, a child board indented under its parent.
  await page.locator('.board-head .boards-button').click()
  const boardsListed = await page.locator('.ctx-menu .ctx-label').allTextContents()
  check(
    [MAIN.title, SPARE.title, ...CHILDREN].every(t => boardsListed.some(l => l.includes(t))) && boardsListed.some(l => l.startsWith('\u2003')),
    `the header's Boards menu lists the project's boards, children indented (${boardsListed.join(' | ')})`,
  )
  await page.keyboard.press('Escape')
  await openBoard(IDEAS.title)
  check(!!(await until(async () => ((await page.locator('.tab.active').getAttribute('title')) ?? '').endsWith(`:${IDEAS.path}`))), 'another board of the project opens')
  const crumbs = await page.locator('.board-crumbs .crumb').allTextContents()
  check(IDEAS.path.includes('/') ? crumbs.includes(MAIN.title) : crumbs.length === 0, `its header names the boards above it (${crumbs.join(' › ')})`)
  check((await page.locator('.tab').count()) === 1, "in the project's tab, one tab per project")
  const tabProject = (await page.locator('.tab.active .tab-project').textContent()) ?? ''
  const tabSub = (await page.locator('.tab.active .tab-sub').textContent()) ?? ''
  check(tabProject.length > 0 && tabSub === `› ${IDEAS.title}`, `the tab names the project and the board (${tabProject} ${tabSub})`)
  await page.getByRole('tab', { name: 'Map' }).click()
  await page.locator('.map-node').first().waitFor()
  check((await page.locator('.map-node').count()) > 30, `map draws the open idea cards (${await page.locator('.map-node').count()})`)
  await shot('02-map')

  // ---- mouse 4 and 5 go back and forward through the tabs and their views ----
  const where = () =>
    page.evaluate(() => ({
      tab: document.querySelector('.tab.active')?.getAttribute('title') ?? '',
      view: document.querySelector('.board-head .segmented .on')?.textContent ?? '',
    }))
  // On Linux the page sees the buttons and steps itself; on Windows they reach the window as app
  // commands instead (the page's own listener is off there, or a press would step twice), so the
  // test sends what each system sends.
  const mouseNav = button =>
    process.platform === 'win32'
      ? app
          .evaluate(({ BrowserWindow }, command) => BrowserWindow.getAllWindows()[0].emit('app-command', {}, command), button === 3 ? 'browser-backward' : 'browser-forward')
          .then(() => true)
      : page.evaluate(b => {
          const opts = { button: b, bubbles: true, cancelable: true }
          // The main area: a board's pane.
          const target = document.querySelector('.board-pane')
          target.dispatchEvent(new MouseEvent('mousedown', opts))
          return !target.dispatchEvent(new MouseEvent('mouseup', opts))
        }, button)
  const isAt = async (tab, view) => {
    const at = await until(async () => {
      const w = await where()
      return w.tab.endsWith(`:${tab}`) && w.view === view && w
    }, 2000)
    return !!at
  }
  const prevented = await mouseNav(3)
  check(prevented && (await isAt(IDEAS.path, 'Board')), `mouse 4 goes back to the tab's board view, and nothing else sees it (${JSON.stringify(await where())})`)
  await mouseNav(3)
  check(await isAt(MAIN.path, 'Board'), `mouse 4 again goes back to the board before (${JSON.stringify(await where())})`)
  check((await page.locator('.tab').count()) === 1, "in the project's one tab")
  await mouseNav(4)
  await mouseNav(4)
  check(await isAt(IDEAS.path, 'Map'), `mouse 5 goes forward again (${JSON.stringify(await where())})`)
  await mouseNav(3)
  await page.getByRole('tab', { name: 'Table', exact: true }).click()
  await mouseNav(4)
  check(await isAt(IDEAS.path, 'Table'), `a view chosen after going back drops the way forward (${JSON.stringify(await where())})`)
  await page.getByRole('tab', { name: 'Map', exact: true }).click()
  await page.locator('.map-node').first().waitFor()

  // ---- one tab per project is the only way: no setting turns it off ----
  await page.locator('.sidebar-head').getByRole('button', { name: /Corkboard settings/ }).click()
  await page.getByRole('dialog').waitFor()
  check((await page.getByRole('dialog').getByRole('checkbox', { name: 'One tab per project' }).count()) === 0, 'Corkboard settings have no One tab per project')
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await until(async () => (await page.getByRole('dialog').count()) === 0)
  await projectRow.click()
  check(!!(await until(async () => isAt(MAIN.path, 'Board'))) && (await page.locator('.tab').count()) === 1, "the main board comes back into the project's one tab")
  await openBoard(IDEAS.title)
  check(await isAt(IDEAS.path, 'Map'), `and the idea board in the view it was last shown in (${JSON.stringify(await where())})`)
  await page.locator('.map-node').first().waitFor()

  // Link two ideas by dragging handle to node.
  const nodes = page.locator('.react-flow__node-card')
  const a = nodes.nth(0)
  const b = nodes.nth(1)
  const aId = await a.getAttribute('data-id')
  const bId = await b.getAttribute('data-id')
  await a.hover()
  const handle = a.locator('.react-flow__handle-right')
  const hb = await handle.boundingBox()
  const tb = await b.locator('.react-flow__handle-left').boundingBox()
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2)
  await page.mouse.down()
  await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2, { steps: 15 })
  await page.mouse.up()
  const linked = await until(() =>
    readFileSync(path.join(root, IDEAS.path, 'cards', `${aId}.md`), 'utf8').includes(bId),
  )
  check(linked, `dragging ${aId} → ${bId} wrote a link into ${aId}.md`)
  check((await until(async () => (await page.locator('.react-flow__edge').count()) >= 1)) !== false, 'the link draws as an edge')

  // Drag a node, its position lands in map.json, and nothing else on the map moves.
  const c = nodes.nth(2)
  const cBefore = await c.boundingBox()
  const nb = await b.boundingBox()
  await page.mouse.move(nb.x + 60, nb.y + 15)
  await page.mouse.down()
  await page.mouse.move(nb.x + 260, nb.y + 215, { steps: 10 })
  await page.mouse.up()
  const placed = await until(() => {
    const map = JSON.parse(readFileSync(path.join(root, IDEAS.path, 'map.json'), 'utf8'))
    return map.nodes[bId]
  })
  check(!!placed, `moving ${bId} saved its position to map.json`)
  await sleep(300)
  const cAfter = await c.boundingBox()
  check(Math.abs(cAfter.x - cBefore.x) < 1 && Math.abs(cAfter.y - cBefore.y) < 1, 'the other cards stay where they were')
  const pinned = Object.keys(JSON.parse(readFileSync(path.join(root, IDEAS.path, 'map.json'), 'utf8')).nodes).length
  check(pinned === (await page.locator('.map-node').count()), `the drag pinned every card on the map (${pinned})`)
  await shot('03-map-linked')

  // Ctrl+Z takes back the map's last changes, the move then the link; Ctrl+Shift+Z puts them back.
  const aFile = path.join(root, IDEAS.path, 'cards', `${aId}.md`)
  const near = (p, q) => Math.abs(p.x - q.x) < 2 && Math.abs(p.y - q.y) < 2
  await page.locator('.map-toolbar .hint').click()
  await page.keyboard.press('Control+z')
  check(await until(async () => near(await b.boundingBox(), nb)), `Ctrl+Z puts ${bId} back where it was`)
  await page.keyboard.press('Control+z')
  check(await until(() => !readFileSync(aFile, 'utf8').includes(bId)), `a second Ctrl+Z unlinks ${aId} and ${bId}`)
  check(await until(async () => (await page.locator('.react-flow__edge').count()) === 0), 'the edge goes with the link')
  await page.keyboard.press('Control+Shift+z')
  check(await until(() => readFileSync(aFile, 'utf8').includes(bId)), 'Ctrl+Shift+Z links them again')
  await page.keyboard.press('Control+y')
  check(await until(async () => !near(await b.boundingBox(), nb)), `Ctrl+Y moves ${bId} again`)
  check(await until(() => readFileSync(path.join(root, IDEAS.path, 'map.json'), 'utf8').includes(`"${bId}"`)), 'the redone move is in map.json')

  // ---- backdrops: one per list; dropping a card on another moves it there ----
  const ideasMeta = JSON.parse(readFileSync(path.join(root, IDEAS.path, 'board.json'), 'utf8'))
  check((await page.locator('.map-area').count()) === ideasMeta.lists.length, `every list has a backdrop (${await page.locator('.map-area').count()})`)
  await page.locator('.react-flow__controls-fitview').click()
  await sleep(300)
  const firstArea = page.locator('.map-area').nth(0)
  const secondArea = page.locator('.map-area').nth(1)
  const fromList = await firstArea.getAttribute('data-area')
  const toList = await secondArea.getAttribute('data-area')
  const mapMover = page.locator('.react-flow__node-card', { has: page.locator('.map-node-meta', { hasText: ideasMeta.lists.find(l => l.id === fromList).title }) }).first()
  const mapMoverId = await mapMover.getAttribute('data-id')
  const mb = await mapMover.boundingBox()
  const tb2 = await secondArea.boundingBox()
  await page.mouse.move(mb.x + mb.width / 2, mb.y + 10)
  await page.mouse.down()
  await page.mouse.move(tb2.x + tb2.width / 2, tb2.y + tb2.height / 2, { steps: 15 })
  await page.mouse.up()
  const moverFile = path.join(root, IDEAS.path, 'cards', `${mapMoverId}.md`)
  check(await until(() => readFileSync(moverFile, 'utf8').includes(`list: ${toList}`)), `dropping ${mapMoverId} on the ${toList} backdrop moved it there`)
  const savedMap = JSON.parse(readFileSync(path.join(root, IDEAS.path, 'map.json'), 'utf8'))
  check(!!savedMap.areas?.[fromList] && !!savedMap.areas?.[toList], 'backdrops are saved in map.json')
  // The drop is one step: Ctrl+Z takes the card back to its list and its place, Ctrl+Y redoes both.
  await page.keyboard.press('Control+z')
  check(await until(() => readFileSync(moverFile, 'utf8').includes(`list: ${fromList}`)), `Ctrl+Z takes ${mapMoverId} back to ${fromList}`)
  check(await until(async () => {
    const box = await mapMover.boundingBox()
    return Math.abs(box.x - mb.x) < 2 && Math.abs(box.y - mb.y) < 2
  }), `and back where it was on the map`)
  await page.keyboard.press('Control+y')
  check(await until(() => readFileSync(moverFile, 'utf8').includes(`list: ${toList}`)), `Ctrl+Y drops ${mapMoverId} on ${toList} again`)

  // Right-click a backdrop: Automatically lay out puts its cards back in columns inside it.
  await secondArea.locator('.area-head').click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: /Automatically lay out/ }).click()
  const laidOut = await until(() => {
    const map = JSON.parse(readFileSync(path.join(root, IDEAS.path, 'map.json'), 'utf8'))
    const a = map.areas[toList]
    const p = map.nodes[mapMoverId]
    return a && p && p.x >= a.x && p.y >= a.y && p.x + 230 <= a.x + a.w && p.y <= a.y + a.h ? map : null
  })
  check(!!laidOut, 'Automatically lay out keeps the cards inside their backdrop')
  await shot('13-map-backdrops')

  // Double-click empty space: an input; Escape (or nothing typed) adds no card.
  const cardsBefore = cardFiles(path.join(root, IDEAS.path, 'cards')).length
  const pane = await page.locator('.react-flow__pane').boundingBox()
  // A spot where the pointer meets the canvas itself (not a card, the controls or the minimap),
  // with canvas all around: a connection dropped within 20 px of a card's dot snaps to it. When a
  // drag starts at `from`, far enough from it to be a drag.
  const findEmpty = from => page.evaluate(({ box, from }) => {
    const pane = (x, y) => document.elementFromPoint(x, y)?.classList.contains('react-flow__pane')
    for (let y = box.y + 40; y < box.y + box.height - 40; y += 23) {
      for (let x = box.x + 80; x < box.x + box.width - 260; x += 37) {
        if (from && Math.hypot(x - from.x, y - from.y) < 150) continue
        if ([[0, 0], [-40, 0], [40, 0], [0, -40], [0, 40]].every(([dx, dy]) => pane(x + dx, y + dy))) return { x, y }
      }
    }
    return null
  }, { box: pane, from })
  const emptyAt = await findEmpty()
  await page.mouse.dblclick(emptyAt.x, emptyAt.y)
  await page.locator('.map-new-card input').waitFor()
  await page.keyboard.press('Escape')
  await sleep(300)
  check((await page.locator('.map-new-card').count()) === 0 && cardFiles(path.join(root, IDEAS.path, 'cards')).length === cardsBefore, 'Escape on a new map card adds nothing')
  await page.mouse.dblclick(emptyAt.x, emptyAt.y)
  await page.locator('.map-new-card input').waitFor()
  await page.mouse.click(pane.x + pane.width / 2, pane.y + 20)
  await sleep(300)
  check(cardFiles(path.join(root, IDEAS.path, 'cards')).length === cardsBefore, 'an empty new card left by clicking away adds nothing')
  // A click on the map's background clears a selection; a pan across it doesn't.
  const mapCards = page.locator('.map-node')
  await mapCards.nth(0).click({ modifiers: ['ControlOrMeta'] })
  await mapCards.nth(1).click({ modifiers: ['ControlOrMeta'] })
  await page.locator('.selection-bar').waitFor()
  const panFrom = await findEmpty()
  await page.mouse.move(panFrom.x, panFrom.y)
  await page.mouse.down()
  await page.mouse.move(panFrom.x + 30, panFrom.y + 20, { steps: 6 })
  await page.mouse.up()
  await sleep(150)
  check((await page.locator('.selection-bar').count()) === 1, 'a pan on the map keeps the selection')
  const clickAt = await findEmpty()
  await page.mouse.click(clickAt.x, clickAt.y)
  check(await until(async () => (await page.locator('.selection-bar').count()) === 0), "a click on the map's background clears the selection")
  await page.mouse.dblclick(emptyAt.x, emptyAt.y)
  await page.keyboard.type('Typed on the map')
  await page.keyboard.press('Enter')
  check(await until(() => cardFiles(path.join(root, IDEAS.path, 'cards')).length === cardsBefore + 1), 'a typed title adds the card')

  // Drag a card's dot to empty space: an input for a new card linked from it.
  const linker = page.locator('.react-flow__node-card').first()
  const linkerId = await linker.getAttribute('data-id')
  await linker.hover()
  const dot = await linker.locator('.react-flow__handle-right').boundingBox()
  await page.mouse.move(dot.x + dot.width / 2, dot.y + dot.height / 2)
  await page.mouse.down()
  const freeAt = await findEmpty({ x: dot.x, y: dot.y })
  await page.mouse.move(freeAt.x, freeAt.y, { steps: 15 })
  await page.mouse.up()
  await page.locator('.map-new-card input').waitFor()
  check((await page.locator('.map-new-card', { hasText: `linked from ${linkerId}` }).count()) === 1, 'dragging a dot to empty space opens a linked new card')
  await page.keyboard.type('Grown from a link')
  await page.keyboard.press('Enter')
  const grown = await until(() => {
    const dir = path.join(root, IDEAS.path, 'cards')
    const f = cardTexts(dir).find(t => t.includes('title: Grown from a link'))
    return f ? /id: (\S+)/.exec(f)[1] : null
  })
  check(!!grown && (await until(() => readFileSync(path.join(root, IDEAS.path, 'cards', `${linkerId}.md`), 'utf8').includes(grown))), `the new card ${grown} is linked from ${linkerId}`)

  // ---- a new board, a card, a drag ----
  await page.locator('.project-row').first().click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'New board…' }).click()
  await page.getByLabel('Title').fill('Scratch board')
  await page.getByRole('button', { name: 'Create board' }).click()
  await page.locator('.column-title', { hasText: 'To do' }).waitFor()
  check(existsSync(path.join(root, 'scratch-board/board.json')), 'new board folder written')
  check((await page.locator('.tab').count()) === 1 && ((await page.locator('.tab.active').getAttribute('title')) ?? '').endsWith(':scratch-board'), "new board opened in the project's tab")
  const todo = page.locator('.column[data-list="todo"]')
  await todo.getByText('+ Add a card').click()
  const adder = await todo.locator('.add-card-form textarea').evaluate(el => getComputedStyle(el).resize)
  check(adder === 'none', `the add-a-card field has no resize grip (${adder})`)
  const adderFill = await todo.locator('.add-card-form textarea').evaluate(el => getComputedStyle(el).backgroundColor)
  await page.keyboard.type('Drag me to done')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  const card = todo.locator('.card', { hasText: 'Drag me to done' })
  await card.waitFor()
  check(existsSync(path.join(root, 'scratch-board/cards/SB-1.md')), 'card file SB-1.md written')

  const cb = await card.boundingBox()
  const doneCol = await page.locator('.column[data-list="done"] .column-body').boundingBox()
  await page.mouse.move(cb.x + 40, cb.y + 12)
  await page.mouse.down()
  await page.mouse.move(cb.x + 60, cb.y + 20, { steps: 4 })
  await page.mouse.move(doneCol.x + 60, doneCol.y + 20, { steps: 20 })
  await page.mouse.up()
  const moved = await until(() => readFileSync(path.join(root, 'scratch-board/cards/SB-1.md'), 'utf8').includes('list: done'))
  check(moved, 'dragging the card to Done rewrote its list')
  check((await page.locator('.column[data-list="done"] .card', { hasText: 'Drag me to done' }).count()) === 1, 'the card shows in Done')

  // ---- the drag tray: no column appears mid-drag; the Archive zone archives ----
  // dnd-kit swallows clicks for 50 ms after a drop; a person never clicks that fast.
  await sleep(120)
  await todo.getByText('+ Add a card').click()
  await todo.locator('textarea').waitFor()
  await page.keyboard.type('Archive me by dragging')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  const victim = page.locator('.card', { hasText: 'Archive me by dragging' })
  await victim.waitFor()
  const columnsBefore = await page.locator('.column').count()
  const vb = await victim.boundingBox()
  await page.mouse.move(vb.x + 40, vb.y + 12)
  await page.mouse.down()
  await page.mouse.move(vb.x + 60, vb.y + 30, { steps: 5 })
  await page.locator('.drag-tray.up').waitFor()
  check((await page.locator('.column').count()) === columnsBefore, 'dragging adds no column (the board does not shift)')
  await sleep(250)
  await shot('08-drag-tray')
  const zone = await page.locator('[data-zone="zone:archive"]').boundingBox()
  await page.mouse.move(zone.x + zone.width / 2, zone.y + zone.height / 2, { steps: 20 })
  await page.mouse.up()
  await sleep(120)
  const archivedId = await until(() => {
    for (const name of ['SB-2.md', 'SB-3.md']) {
      const f = path.join(root, 'scratch-board/cards', name)
      if (existsSync(f) && readFileSync(f, 'utf8').includes('Archive me') && readFileSync(f, 'utf8').includes('archived: true')) return name
    }
    return ''
  })
  check(!!archivedId, `dropping on the tray's Archive zone archived the card (${archivedId})`)
  check((await page.locator('.toast').getByRole('button', { name: 'Undo' }).count()) === 1, 'with Undo on its toast')
  check((await page.locator('.card', { hasText: 'Archive me by dragging' }).count()) === 0, 'the archived card left the board')

  // ---- a selection moves together: grab one of the selected cards, drop them all in Done ----
  for (const title of ['Group one', 'Group two']) {
    await todo.getByText('+ Add a card').click()
    await todo.locator('textarea').waitFor()
    await page.keyboard.type(title)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    await todo.locator('.card', { hasText: title }).waitFor()
  }
  const groupOne = todo.locator('.card', { hasText: 'Group one' })
  const groupTwo = todo.locator('.card', { hasText: 'Group two' })
  await groupOne.click({ modifiers: ['ControlOrMeta'] })
  await groupTwo.click({ modifiers: ['ControlOrMeta'] })
  check((await todo.locator('.card.selected').count()) === 2, 'Ctrl-click selects two cards')
  const gb = await groupTwo.boundingBox()
  const doneBody = await page.locator('.column[data-list="done"] .column-body').boundingBox()
  await page.mouse.move(gb.x + 40, gb.y + 12)
  await page.mouse.down()
  await page.mouse.move(gb.x + 60, gb.y + 20, { steps: 4 })
  await page.locator('.drag-count', { hasText: '2' }).waitFor()
  check((await todo.locator('.card', { hasText: 'Group one' }).count()) === 0, 'the rest of the selection folds into the dragged card')
  await page.mouse.move(doneBody.x + 60, doneBody.y + doneBody.height - 10, { steps: 20 })
  await sleep(150)
  await shot('08b-drag-selection')
  await page.mouse.up()
  const groupFiles = () => cardTexts(path.join(root, 'scratch-board/cards')).filter(t => /title: Group (one|two)/.test(t))
  check(
    await until(() => groupFiles().length === 2 && groupFiles().every(t => t.includes('list: done'))),
    'dragging one selected card moved the whole selection to Done',
  )
  const doneTitles = await page.locator('.column[data-list="done"] .card-title').allTextContents()
  // Done sorts itself by last update, so the pair lands together but in either order.
  const one = doneTitles.indexOf('Group one')
  const two = doneTitles.indexOf('Group two')
  check(one >= 0 && two >= 0 && Math.abs(one - two) === 1, `the selection lands together (${doneTitles.join(', ')})`)
  await sleep(120)
  // A selected card archived from its menu leaves the selection: the bar counts the one left.
  const archiveSelBar = page.locator('.selection-bar .sel-count')
  check((await archiveSelBar.textContent()) === '2 selected', 'the dropped pair is still selected')
  await page.locator('.column[data-list="done"] .card', { hasText: 'Group one' }).click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Archive', exact: true }).click()
  check(
    await until(async () => (await archiveSelBar.textContent().catch(() => '')) === '1 selected'),
    `archiving a selected card takes it out of the selection (${await archiveSelBar.textContent().catch(() => 'no bar')})`,
  )
  await page.locator('.column[data-list="done"] .card', { hasText: 'Group two' }).click({ modifiers: ['ControlOrMeta'] })
  check((await page.locator('.selection-bar').count()) === 0, 'and the last one toggles off with Ctrl-click')

  // A click on the board's empty space clears a selection, and so does Escape; a pan doesn't.
  const selectPair = async () => {
    const cards = page.locator('.kanban .card[data-card]:visible')
    await cards.nth(0).click({ modifiers: ['ControlOrMeta'] })
    await cards.nth(1).click({ modifiers: ['ControlOrMeta'] })
    await page.locator('.selection-bar').waitFor()
  }
  // A spot below a list where the pointer meets the board itself.
  const belowCards = await page.evaluate(() => {
    const board = document.querySelector('.kanban')
    for (const column of board.querySelectorAll('.column')) {
      const r = column.getBoundingClientRect()
      const x = r.left + r.width / 2
      const y = r.bottom + 30
      if (document.elementFromPoint(x, y) === board) return { x, y }
    }
    return null
  })
  check(!!belowCards, 'a list has room below it')
  await selectPair()
  await page.mouse.move(belowCards.x, belowCards.y)
  await page.mouse.down()
  await page.mouse.move(belowCards.x - 60, belowCards.y, { steps: 6 })
  await page.mouse.up()
  await sleep(150)
  check((await page.locator('.selection-bar').count()) === 1, 'a pan across the board keeps the selection')
  await page.mouse.click(belowCards.x, belowCards.y)
  check(await until(async () => (await page.locator('.selection-bar').count()) === 0), 'a click on the board below a list clears the selection')
  await selectPair()
  await page.keyboard.press('Escape')
  check(await until(async () => (await page.locator('.selection-bar').count()) === 0), 'Escape clears the selection')

  // ---- lists from the board: add one, rename it, collapse it ----
  await page.getByRole('button', { name: '+ Add a list' }).click()
  await page.keyboard.type('Bugs')
  await page.keyboard.press('Enter')
  await page.locator('.column[data-list="bugs"]').waitFor()
  check(readFileSync(path.join(root, 'scratch-board/board.json'), 'utf8').includes('"Bugs"'), 'a list added from the board lands in board.json')
  await page.keyboard.press('Escape')
  await page.locator('.column[data-list="bugs"] .column-title').dblclick()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('Known bugs\n')
  check(await until(() => readFileSync(path.join(root, 'scratch-board/board.json'), 'utf8').includes('"Known bugs"')), 'double-clicking a list title renames it')
  // The whole header answers, not only the line of the title: its padding above and the space
  // around the count too. Its ⋯ button keeps its own click.
  const head = await page.locator('.column[data-list="bugs"] .column-head').boundingBox()
  const count = await page.locator('.column[data-list="bugs"] .column-count').boundingBox()
  for (const [x, y, where] of [[head.x + head.width / 2, head.y + 4, 'above the title'], [count.x - 4, count.y + count.height / 2, 'beside the count']]) {
    await page.mouse.dblclick(x, y)
    check(
      await page.locator('.column[data-list="bugs"] .rename-list').evaluate(el => el === document.activeElement).catch(() => false),
      `double-clicking a list's header ${where} renames it too`,
    )
    await page.keyboard.press('Escape')
  }
  const renamed = page.locator('.card[data-card="SB-1"]')
  const faceBefore = await renamed.evaluate(el => {
    const r = el.querySelector('.card-title').getBoundingClientRect()
    return { title: [r.x, r.y], meta: el.querySelector('.card-meta').getBoundingClientRect().y }
  })
  // Whether the card modal (or any dialog) showed at any moment, even for a frame.
  const watchModal = () =>
    page.evaluate(() => {
      window.__modalSeen = false
      const seen = () => !!document.querySelector('.card-modal, [role="dialog"]')
      window.__modalWatch?.disconnect()
      window.__modalWatch = new MutationObserver(() => (window.__modalSeen ||= seen()))
      window.__modalWatch.observe(document.body, { childList: true, subtree: true })
    })
  const modalSeen = () =>
    page.evaluate(() => {
      window.__modalWatch?.disconnect()
      return window.__modalSeen || !!document.querySelector('.card-modal, [role="dialog"]')
    })
  await watchModal()
  await renamed.locator('.card-title').dblclick()
  await page.waitForTimeout(600)
  check(!(await modalSeen()), 'double-clicking a card never shows the card modal, not even for a moment')
  const faceEditing = await renamed.evaluate(el => {
    const r = el.querySelector('.rename-card').getBoundingClientRect()
    return { title: [r.x, r.y], meta: el.querySelector('.card-meta').getBoundingClientRect().y }
  })
  check(
    faceEditing.title[0] === faceBefore.title[0] && faceEditing.title[1] === faceBefore.title[1] && faceEditing.meta === faceBefore.meta,
    `opening a card's title for editing moves nothing (${JSON.stringify(faceBefore)} → ${JSON.stringify(faceEditing)})`,
  )
  const fills = await page.evaluate(() => {
    const bg = sel => getComputedStyle(document.querySelector(sel)).backgroundColor
    return { editing: bg('.card[data-card="SB-1"]'), rest: bg('.card:not([data-card="SB-1"])') }
  })
  check(fills.editing !== fills.rest, `a card being renamed has a fill of its own (${fills.editing} vs ${fills.rest})`)
  check(fills.editing === adderFill, `the add-a-card field has the same fill (${adderFill})`)
  await page.keyboard.type(' and a title long enough to wrap over several lines of the card, to be edited whole')
  const field = await renamed.locator('.rename-card').evaluate(el => {
    const s = getComputedStyle(el)
    return { lines: el.clientHeight / parseFloat(s.lineHeight), scrolls: el.scrollHeight > el.clientHeight, resize: s.resize }
  })
  check(field.lines > 2.5 && !field.scrolls && field.resize === 'none', `a long title grows the field whole, with no scrollbar or grip (${JSON.stringify(field)})`)
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('Thrown away')
  await page.keyboard.press('Escape')
  check((await renamed.locator('.rename-card').count()) === 0 && (await renamed.locator('.card-title').textContent()) === 'Drag me to done', 'Escape leaves a card title as it was')
  await renamed.locator('.card-title').dblclick()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('Drag me to done, renamed\n')
  check(
    await until(() => readFileSync(path.join(root, 'scratch-board/cards/SB-1.md'), 'utf8').includes('title: Drag me to done, renamed')),
    'double-clicking a card edits its title',
  )
  await page.keyboard.press('Escape')
  await renamed.click()
  check(!!(await until(async () => (await page.locator('.card-modal').count()) === 1, 3000)), 'a single click on a card still opens it')
  check((await page.locator('.card-modal .card-id').textContent()).trim() === 'SB-1', 'the card clicked')
  await page.keyboard.press('Escape')
  await until(async () => (await page.locator('.card-modal').count()) === 0)
  await watchModal()
  await renamed.click({ modifiers: ['ControlOrMeta'] })
  check((await renamed.getAttribute('class')).includes('selected'), 'a Ctrl-click selects the card at once')
  await page.waitForTimeout(600)
  check(!(await modalSeen()), 'and opens nothing')
  await renamed.click({ modifiers: ['ControlOrMeta'] })
  check(!(await renamed.getAttribute('class')).includes('selected'), 'a second Ctrl-click takes it out')
  await page.locator('.column[data-list="bugs"] .column-head').click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Collapse list' }).click()
  check((await page.locator('.column.collapsed[data-list="bugs"]').count()) === 1, 'the list menu collapses a list')
  await page.locator('.column.collapsed[data-list="bugs"]').click()

  // ---- drag a list by its header to reorder the board ----
  await sleep(120)
  const scrollBefore = await page.locator('.kanban').evaluate(el => el.scrollLeft)
  const todoHead = await page.locator('.column[data-list="todo"] .column-head').boundingBox()
  const doingHead = await page.locator('.column[data-list="doing"] .column-head').boundingBox()
  await page.mouse.move(doingHead.x + 40, doingHead.y + doingHead.height / 2)
  await page.mouse.down()
  await page.mouse.move(doingHead.x + 30, doingHead.y + 20, { steps: 4 })
  await page.locator('.column-preview').waitFor()
  check((await page.locator('.drag-tray.up').count()) === 0, 'a list drag raises no card tray')
  await page.mouse.move(todoHead.x + 20, todoHead.y + 20, { steps: 20 })
  await sleep(150)
  await shot('12-list-drag')
  await page.mouse.up()
  await sleep(150)
  const order = await until(() => {
    const ids = JSON.parse(readFileSync(path.join(root, 'scratch-board/board.json'), 'utf8')).lists.map(l => l.id)
    return ids[0] === 'doing' ? ids : null
  })
  check(!!order, `dragging Doing's header before To do reorders board.json (${order?.join(', ')})`)
  const onScreen = await page.locator('.kanban > .column[data-list]').evaluateAll(els => els.map(e => e.dataset.list))
  check(onScreen.slice(0, 2).join() === 'doing,todo', `and the board shows it (${onScreen.join(', ')})`)
  check((await page.locator('.kanban').evaluate(el => el.scrollLeft)) === scrollBefore, 'a header drag does not pan the board')

  // ---- a change made on disk shows up live (what a Claude session does) ----
  const file = path.join(root, 'scratch-board/cards/SB-1.md')
  writeFileSync(file, readFileSync(file, 'utf8').replace('list: done', 'list: doing'))
  const live = await until(async () => (await page.locator('.column[data-list="doing"] .card', { hasText: 'Drag me to done' }).count()) === 1)
  check(live, 'a card file edited on disk moved columns on screen')

  // ---- a list sorted by last update keeps itself sorted; a change on disk re-sorts it ----
  for (const title of ['Sorted older', 'Sorted newer']) {
    await todo.getByText('+ Add a card').click()
    await page.keyboard.type(title)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    await todo.locator('.card', { hasText: title }).waitFor()
    await sleep(20)
  }
  const firstInTodo = async () => (await todo.locator('.card .card-title').first().textContent())?.trim()
  check((await firstInTodo()) === 'Sorted older', `a new board's To do keeps its cards in their positions (${await firstInTodo()})`)
  const sortTodo = async name => {
    await todo.locator('.column-head').click({ button: 'right' })
    await page.locator('.ctx-menu').getByRole('menuitem', { name: /Sort cards by/ }).hover()
    await page.locator('.ctx-menu').getByRole('menuitem', { name }).click()
  }
  const todoSort = () => JSON.parse(readFileSync(path.join(root, 'scratch-board/board.json'), 'utf8')).lists.find(l => l.id === 'todo')?.sort
  await sortTodo(/Last updated/)
  check(await until(() => todoSort() === 'updated'), 'Sort cards by › Last updated is kept in board.json')
  check(await until(async () => (await firstInTodo()) === 'Sorted newer'), 'a list sorted by last update shows its last updated card first')
  await sortTodo(/Manual/)
  check(await until(() => todoSort() === 'manual'), 'Sort cards by › Manual is kept in board.json')
  check(await until(async () => (await firstInTodo()) === 'Sorted older'), 'a manual list shows its cards in their positions')
  await sortTodo(/Last updated/)
  check(await until(async () => (await firstInTodo()) === 'Sorted newer'), 'and back to last updated first')
  const olderId = /^id: (\S+)$/m.exec(cardTexts(path.join(root, 'scratch-board/cards')).find(t => t.includes('title: Sorted older')))[1]
  const olderFile = path.join(root, 'scratch-board/cards', `${olderId}.md`)
  const later = new Date(Date.now() + 60000).toISOString()
  writeFileSync(olderFile, readFileSync(olderFile, 'utf8').replace(/^created: .*$/m, line => `${line}\nupdated: ${later}`))
  check(await until(async () => (await firstInTodo()) === 'Sorted older'), 'a card updated on disk rises to the top of its list')

  // ---- the board settings save what they don't edit: a sorted, coloured list keeps both ----
  const scratchLists = () => JSON.parse(readFileSync(path.join(root, 'scratch-board/board.json'), 'utf8')).lists
  const todoWas = scratchLists().find(l => l.id === 'todo')
  check(!!todoWas.color && todoWas.sort === 'updated', `To do has a colour and a sort to keep (${todoWas.color}, ${todoWas.sort})`)
  await page.locator('.board-head').getByRole('button', { name: 'Board settings', exact: true }).click()
  const settingsDialog = page.getByRole('dialog')
  await settingsSection('lists')
  await settingsDialog.getByRole('textbox', { name: `List ${scratchLists().findIndex(l => l.id === 'todo') + 1} title` }).fill('To do soon')
  await settingsDialog.getByRole('button', { name: 'Save' }).click()
  check(await until(() => scratchLists().find(l => l.id === 'todo')?.title === 'To do soon'), 'a list renamed in the board settings is saved')
  const todoNow = scratchLists().find(l => l.id === 'todo')
  check(todoNow.color === todoWas.color && todoNow.sort === todoWas.sort, `and keeps its colour and its sort (${todoNow.color}, ${todoNow.sort})`)

  // ---- a list for known test failures: added and picked in one visit, then named in the prompt ----
  const scratchFlow = () => JSON.parse(readFileSync(path.join(root, 'scratch-board/board.json'), 'utf8')).flow
  await page.locator('.board-head').getByRole('button', { name: 'Board settings', exact: true }).click()
  await settingsSection('lists')
  await settingsDialog.getByRole('button', { name: 'Add a list', exact: true }).click()
  await settingsDialog.getByRole('textbox', { name: `List ${scratchLists().length + 1} title`, exact: true }).fill('Flaky tests')
  await settingsSection('flow')
  await settingsDialog.getByLabel('Known test failures go in').selectOption({ label: 'Flaky tests' })
  await shot('08c-known-failures')
  await settingsDialog.getByRole('button', { name: 'Save' }).click()
  check(!!(await until(() => scratchFlow()?.failures === 'flaky-tests')), `a list added in the settings can be picked for known test failures before it is saved (${JSON.stringify(scratchFlow())})`)
  check(scratchLists().some(l => l.id === 'flaky-tests') && scratchFlow().done === 'done', 'the list has that id, and the rest of the flow stays')
  await page.locator(`.card[data-card="${olderId}"]`).click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Copy' }).hover()
  await page.getByRole('menuitem', { name: /Tackle prompt/ }).click()
  check(
    !!(await until(async () => (await app.evaluate(({ clipboard }) => clipboard.readText())).includes('"Flaky tests" list (`flaky-tests`)'))),
    "a card's tackle prompt then has the session share the failures that aren't its own there",
  )

  // ---- the board repo commits itself ----
  const log = await until(() => {
    const out = execFileSync('git', ['log', '--format=%B', '-5'], { cwd: root }).toString()
    return out.includes('SB-1') ? out : ''
  }, 8000)
  check(!!log, `board repo auto-committed:\n${log}`)

  // ---- the status bar: the code repo's box, a push that sets the upstream, a commit, a pull ----
  await showMain()
  const repoPanel = page.locator('.status-bar')
  check(await until(async () => (await repoPanel.locator('.repo-box .repo-branch').textContent().catch(() => '')) === 'main'), "the status bar has the code repo's box, with its branch")
  check((await repoPanel.locator('.repo-note').textContent().catch(() => '')) === 'no upstream', 'and that it has no upstream yet')
  check((await repoPanel.locator('.repo-clean').count()) === 1, 'and that nothing is changed: clean')
  const repoName = path.basename(codeRepo)
  check((await repoPanel.locator('.repo-name').textContent()) === repoName, `named after its folder (${repoName})`)
  const panelBox = await repoPanel.boundingBox()
  const paneBox = await page.locator('.board-pane').boundingBox()
  check(
    panelBox.y >= paneBox.y + paneBox.height - 1 && Math.abs(panelBox.width - paneBox.width) <= 2,
    "it runs along the bottom of the project's main area, under the board",
  )
  // The board ends above the bar, even with a side panel taller than the window (a long list of
  // sessions), which once made the main area run past the window's bottom, the lists with it.
  await page.evaluate(() => {
    const spacer = document.createElement('div')
    spacer.className = 'e2e-tall'
    spacer.style.height = '2400px'
    const panel = document.querySelector('.sidebar .tree') ?? document.querySelector('.sidebar .rail-marks')
    panel.append(spacer)
  })
  await sleep(100)
  const doneEnd = await boardEnds(page, 'done')
  check(doneEnd.scrolls, `Done is long enough to scroll (${doneEnd.scrolls})`)
  check(
    doneEnd.last <= doneEnd.bar + 0.5 && doneEnd.bar < doneEnd.window && doneEnd.pane <= doneEnd.bar + 0.5,
    `its last item, scrolled to, ends above the status bar, which is in the window (${JSON.stringify(doneEnd)})`,
  )
  check(await page.locator('.e2e-tall').evaluate(el => el.parentElement.scrollHeight > el.parentElement.clientHeight), 'and the side panel scrolls instead')
  for (const view of ['Map', 'Table']) {
    await page.locator('.segmented').getByRole('tab', { name: view }).click()
    await sleep(150)
    const ends = await boardEnds(page)
    check(ends.view <= ends.bar + 0.5 && ends.bar < ends.window, `the ${view.toLowerCase()} ends above it too (${JSON.stringify(ends)})`)
  }
  await page.locator('.segmented').getByRole('tab', { name: 'Board' }).click()
  await page.locator('.column[data-list="done"] .card').first().click({ modifiers: ['ControlOrMeta'] })
  await page.locator('.selection-bar').waitFor()
  const selEnd = await boardEnds(page)
  check(selEnd.selection <= selEnd.bar && selEnd.selection > 0, `and the selection bar floats above it (${JSON.stringify(selEnd)})`)
  await page.locator('.selection-bar').getByRole('button', { name: 'Clear' }).click()
  await page.evaluate(() => document.querySelector('.e2e-tall')?.remove())
  const edge = await repoPanel.locator('.repo-box').first().evaluate(el => getComputedStyle(el, '::before').backgroundColor)
  check(!!edge && edge !== 'rgba(0, 0, 0, 0)', `the box has a colour edge of its own (${edge})`)
  const groupNames = await repoPanel.locator('.repo-actions button').allTextContents()
  check(groupNames.join() === 'Push,Pull,Run', `Push, Pull and Run in one group (${groupNames.join()})`)
  await repoPanel.getByRole('button', { name: 'Push' }).click()
  const pushDialog = page.getByRole('dialog')
  check((await pushDialog.locator('h2').textContent()) === 'Push main to origin?', 'Push asks first, naming the branch and the remote')
  await pushDialog.getByRole('button', { name: 'Push' }).click()
  // Nothing ahead and nothing behind shows no arrow at all.
  const ahead = async () => ((await repoPanel.locator('.repo-ahead').count()) ? await repoPanel.locator('.repo-ahead').textContent() : '')
  check(
    await until(async () => (await repoPanel.locator('.repo-note').count()) === 0 && (await ahead()) === ''),
    'the push set the upstream: nothing ahead',
  )
  const remoteHead = () => execFileSync('git', ['rev-parse', 'main'], { cwd: codeRemote }).toString().trim()
  const localHead = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: codeRepo }).toString().trim()
  check(remoteHead() === localHead(), 'the branch reached the code repo\'s remote')
  execFileSync('git', ['-c', 'user.email=e@x', '-c', 'user.name=E', 'commit', '-q', '--allow-empty', '-m', 'Tune the drill'], { cwd: codeRepo })
  check(await until(async () => (await ahead()) === '↑1'), 'a commit made outside the app shows as one ahead')
  writeFileSync(path.join(codeRepo, 'notes.txt'), 'not committed\n')
  // A new file touches nothing git watches: coming back to the window reads it.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].emit('focus'))
  check(await until(async () => (await repoPanel.locator('.repo-changed').textContent().catch(() => '')) === '1 changed'), 'an uncommitted file shows as changed, on focus')
  await repoPanel.getByRole('button', { name: 'Push' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Push' }).click()
  check(await until(async () => (await ahead()) === ''), 'Push (confirmed) brings it back to nothing ahead')
  check(remoteHead() === localHead(), 'and the commit is on the remote')
  const codeOther = path.join(scratch, 'code-other')
  execFileSync('git', ['clone', '-q', codeRemote, codeOther])
  execFileSync('git', ['-c', 'user.email=e@x', '-c', 'user.name=E', 'commit', '-q', '--allow-empty', '-m', 'From the other machine'], { cwd: codeOther })
  execFileSync('git', ['push', '-q'], { cwd: codeOther })
  await repoPanel.getByRole('button', { name: 'Pull' }).click()
  check(!!(await until(async () => (await page.locator('.toast').textContent().catch(() => '')) === 'Pulled 1 commit')), 'Pull brought in the other clone\'s commit')
  check(execFileSync('git', ['log', '-1', '--format=%s'], { cwd: codeRepo }).toString().trim() === 'From the other machine', 'fast-forwarding the branch')
  check((await readFileSync(path.join(codeRepo, 'notes.txt'), 'utf8')) === 'not committed\n', 'and leaving the uncommitted file alone')

  // ---- the branch picker: a new branch, back to main; the History page from its foot ----
  const branchNow = () => execFileSync('git', ['branch', '--show-current'], { cwd: codeRepo }).toString().trim()
  const branchPicker = page.locator('.branch-picker')
  await repoPanel.locator('.repo-branch').click()
  check(
    !!(await until(async () => ((await branchPicker.locator('.search-result').first().textContent().catch(() => '')) ?? '').startsWith('main'))),
    'the branch in the box opens the branch picker, the branch checked out first',
  )
  await branchPicker.locator('input').fill('e2e-moon')
  check(
    ((await branchPicker.locator('.search-result').first().textContent()) ?? '').includes('Make e2e-moon from main'),
    'a name no branch has offers to make it from the branch checked out',
  )
  await page.keyboard.press('Enter')
  check(!!(await until(async () => (await repoPanel.locator('.repo-branch').textContent()) === 'e2e-moon')), 'Enter makes it and switches to it; the box follows')
  check(branchNow() === 'e2e-moon', 'in the code repo itself')
  check(existsSync(path.join(codeRepo, 'notes.txt')), 'the uncommitted file coming along')
  await repoPanel.locator('.repo-branch').click()
  await branchPicker.locator('input').fill('mai')
  await until(async () => ((await branchPicker.locator('.search-result').first().textContent().catch(() => '')) ?? '').startsWith('main'))
  await page.keyboard.press('Enter')
  check(!!(await until(async () => (await repoPanel.locator('.repo-branch').textContent()) === 'main')) && branchNow() === 'main', 'typing part of a name and Enter switches back to main')
  // A commit with a file in it, not pushed yet: the code repo's others are empty.
  writeFileSync(path.join(codeRepo, 'rover.txt'), 'six wheels\n')
  execFileSync('git', ['add', 'rover.txt'], { cwd: codeRepo })
  execFileSync('git', ['-c', 'user.email=e@x', '-c', 'user.name=E', 'commit', '-q', '-m', 'Give the rover six wheels'], { cwd: codeRepo })
  await repoPanel.locator('.repo-branch').click()
  await branchPicker.getByRole('button', { name: 'History of main' }).click()
  const historyTab = page.locator('.files-tab-button')
  check(
    !!(await until(async () => (await page.locator('.history-view').isVisible()) && (await historyTab.textContent())?.includes('History'))),
    "the picker's foot opens the History page, in the project's Files tab, which says so",
  )
  const subjects = () => page.locator('.history-commit .history-subject').allTextContents()
  check(
    !!(await until(async () => (await subjects()).slice(0, 2).join() === '↑Give the rover six wheels,From the other machine')),
    `the branch's commits, newest first, the one not pushed marked (${(await subjects()).slice(0, 3)})`,
  )
  check(
    !!(await until(async () => (await page.locator('.history-detail .ch-file .ch-path').allTextContents()).join() === 'rover.txt')),
    'the newest is picked, with its files',
  )
  check(!!(await until(async () => (await page.locator('.history-detail .ch-monaco').isVisible()))), 'and the diff of the first')
  execFileSync('git', ['push', '-q'], { cwd: codeRepo })
  check(!!(await until(async () => (await page.locator('.history-unpushed').count()) === 0)), 'a push, seen by the status bar, clears the mark')
  await page.locator('.history-commit', { hasText: 'Fix the drill sound' }).click()
  const cardChip = page.locator('.history-card', { hasText: COMMITTED })
  check(!!(await until(async () => (await cardChip.count()) === 1)), `a commit's Card: trailer names its card (${COMMITTED})`)
  await page.locator('.files-pages').getByRole('tab', { name: 'Files' }).click()
  check(!!(await until(async () => (await page.locator('.history-view').count()) === 0 && (await historyTab.textContent())?.includes('Files'))), 'the switch goes back to the Files page')
  await historyTab.getByRole('button', { name: 'Close the Files tab' }).click()
  check(!!(await until(async () => (await historyTab.count()) === 0)), 'and its × closes the tab')

  // ---- the board's run command: Run, Restart, Stop ----
  const runs = () => (existsSync(runLog) ? readFileSync(runLog, 'utf8').split('\n').filter(Boolean) : [])
  const runTabs = page.locator('.session-row', { hasText: `Run: ${MAIN.title}` })
  await repoPanel.getByRole('button', { name: 'Run' }).click()
  check(await until(() => runs().length === 1, 15000), 'Run starts the board\'s command')
  // The app's folder comes from git, in long names; a Windows runner's temp folder is an 8.3 short
  // name (RUNNER~1), which only the native realpath expands, and Windows paths ignore case.
  const samePath = (a, b) => {
    const [x, y] = [a, b].map(p => realpathSync.native(p))
    return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y
  }
  check(samePath(runs()[0], codeRepo), 'in the code repo\'s main checkout')
  check((await runTabs.count()) === 1, `in a session of its own, named after the board (Run: ${MAIN.title})`)
  check(
    !!(await until(async () => (await page.locator('.session-view').isVisible()) && (await page.locator('.board-pane').count()) === 0)),
    'which comes to the front, as a tackle does',
  )
  // Under a session of the project the bar stays, the session's board's repos in it.
  check(!!(await until(async () => (await repoPanel.locator('.repo-box').count()) === 1)), 'the status bar stays under the session, with its repo')
  const barUnder = await repoPanel.boundingBox()
  const sessionAbove = await page.locator('.session-view').boundingBox()
  check(barUnder.y >= sessionAbove.y + sessionAbove.height - 1, 'below the session')
  check(await until(async () => (await repoPanel.getByRole('button', { name: 'Stop' }).count()) === 1), 'while it runs, Run is Stop, there under the session')
  check((await repoPanel.locator('.repo-actions button').allTextContents()).join() === 'Push,Pull,Stop,Restart', 'with Restart beside it, in the same group')
  await repoPanel.getByRole('button', { name: 'Restart' }).click()
  check(await until(() => runs().length === 2, 15000), 'Restart, from under the session, stops it and starts it again')
  check(await until(async () => (await runTabs.count()) === 1), 'in one session, the one before replaced')
  await repoPanel.getByRole('button', { name: 'Stop' }).click()
  check(await until(async () => (await repoPanel.getByRole('button', { name: 'Run' }).count()) === 1, 10000), 'Stop ends it, and the button is Run again')
  check((await runTabs.count()) === 1 && (await runTabs.first().getAttribute('class')).includes('exited'), 'its session stays, ended, for its output')
  await runTabs.first().click({ button: 'middle' })
  check(await until(async () => (await runTabs.count()) === 0), 'and a middle click on its row ends it, as any session')

  await openBoard(SPARE.title)
  check(await until(async () => (await repoPanel.locator('.repo-box').count()) === 0), 'a board with no code repo has no box in the status bar')

  // ---- card detail, commits and tackling ----
  await showMain()
  await page.locator('.column[data-list="tofix"] .card').first().click()
  await page.locator('.card-modal').waitFor()
  const openId = (await page.locator('.card-modal .card-id').textContent()).trim()
  check(openId.startsWith(`${MAIN.key}-`), `the card modal opened for ${openId}`)
  await shot('04-drawer')
  const cardModal = page.locator('.card-modal')
  const sideBySide = () =>
    cardModal.evaluate(el => el.querySelector('.cm-side').getBoundingClientRect().left >= el.querySelector('.cm-main').getBoundingClientRect().right - 0.5)
  check(await sideBySide(), 'its properties sit beside the description')

  // At the narrowest the app opens to (its window's minWidth), the board header gives its parts
  // up one by one rather than hanging out of the pane (CORK-138), and the card modal is one
  // column, its properties under the description.
  await page.setViewportSize({ width: 900, height: 940 }).catch(() => {})
  await sleep(100)
  check(!(await sideBySide()), 'a narrow window stacks the card modal in one column')
  const narrowHead = await page.evaluate(() => {
    const edge = document.querySelector('.board-pane').getBoundingClientRect().right
    return {
      out: [...document.querySelectorAll('.board-head > *')]
        .filter(el => el.getBoundingClientRect().right > edge + 0.5)
        .map(el => String(el.className || el.tagName)),
      views: document.querySelectorAll('.board-head .segmented button').length,
      filter: Math.round(document.querySelector('.board-head .filter').getBoundingClientRect().width),
    }
  })
  check(
    narrowHead.out.length === 0 && narrowHead.views === 3 && narrowHead.filter > 60,
    `a narrow board header stays in its pane, views and filter and all (${JSON.stringify(narrowHead)})`,
  )
  await page.setViewportSize({ width: 1500, height: 940 }).catch(() => {})

  // Its id copies itself on a click.
  await app.evaluate(({ clipboard }) => clipboard.writeText(''))
  await page.locator('.card-modal').getByRole('button', { name: openId, exact: true }).click()
  check((await app.evaluate(({ clipboard }) => clipboard.readText())) === openId, `clicking the card's id put ${openId} on the clipboard`)
  check(!!(await until(async () => (await page.locator('.toast').textContent().catch(() => '')) === `Copied ${openId}`, 5000)), 'and says so')

  // A table in the description wraps its headers and stays inside the box: the Table view's rules
  // (nowrap, sticky, a pointer on every row) are scoped to that view.
  const mdTable = await page.locator('.card-modal .markdown table').evaluate(table => {
    const box = table.closest('.markdown').getBoundingClientRect()
    const th = getComputedStyle(table.querySelector('th'))
    return { inside: table.getBoundingClientRect().right <= box.right + 0.5, wrap: th.whiteSpace, position: th.position, cursor: getComputedStyle(table.querySelector('tbody tr')).cursor }
  })
  check(mdTable.inside && mdTable.wrap !== 'nowrap' && mdTable.position === 'static' && mdTable.cursor !== 'pointer', `a description's table wraps and stays in its box (${JSON.stringify(mdTable)})`)

  // A description's links open in the browser and leave the window where it was (CORK-68).
  const descLinkCardFile = path.join(root, MAIN.path, 'cards', `${openId}.md`)
  const descLinkBody = readFileSync(descLinkCardFile, 'utf8')
  writeFileSync(descLinkCardFile, `${descLinkBody.replace(/\s+$/, '')}\n\nSee [the docs](https://example.com/desc-link) and [the plan](notes/plan.md).\n`)
  const descLinkWeb = page.locator('.card-modal .markdown a', { hasText: 'the docs' })
  await descLinkWeb.waitFor()
  const descLinkPage = page.url()
  await descLinkWeb.click()
  check(!!(await until(() => openedUrls().includes('https://example.com/desc-link'))), "a click on a description's web link opens it in the browser")
  await page.locator('.card-modal .markdown a', { hasText: 'the plan' }).click()
  await page.waitForTimeout(300)
  check(page.url() === descLinkPage && openedUrls().every(u => !u.includes('plan.md')), `and the window stays on the app (${page.url()}); a relative link does nothing`)
  // Any navigation away from the app is turned back by the main process, a web page sent to the
  // browser. Emitted as the window gets it: a real one turned back leaves Playwright waiting on it.
  const descNav = url =>
    app.evaluate(({ BrowserWindow }, url) => {
      let prevented = false
      BrowserWindow.getAllWindows()[0].webContents.emit('will-navigate', { preventDefault: () => (prevented = true) }, url)
      return prevented
    }, url)
  check((await descNav('https://example.com/desc-nav')) && !!(await until(() => openedUrls().includes('https://example.com/desc-nav'))), 'a navigation of the window to a web page is turned back and goes to the browser')
  check((await descNav('file:///etc/hostname')) && !openedUrls().includes('file:///etc/hostname'), 'one to a file is turned back and opens nothing')
  check(!(await descNav(descLinkPage)), "the app's own page may load again (a reload)")
  check(page.url() === descLinkPage && (await page.locator('.card-modal').count()) === 1, 'and the window keeps the app')
  writeFileSync(descLinkCardFile, descLinkBody)
  await until(async () => (await page.locator('.card-modal .markdown a', { hasText: 'the docs' }).count()) === 0)

  // The card's due date sets and clears `due:`; the face's ⏰ turns red once it is past (CORK-83).
  const dueInput = page.locator('.card-modal .due-input')
  const dueBadge = page.locator(`.card[data-card="${openId}"] .badge`, { hasText: '⏰' })
  const dueUpdated = () => /^updated: (.*)$/m.exec(readFileSync(descLinkCardFile, 'utf8'))?.[1]
  const dueUpdatedBefore = dueUpdated()
  await dueInput.fill('2026-11-02')
  check(await until(() => /^due: 2026-11-02$/m.test(readFileSync(descLinkCardFile, 'utf8'))), 'a date in the card modal writes due: 2026-11-02 into the card file')
  check(dueUpdated() !== dueUpdatedBefore, 'and stamps updated')
  check(await until(async () => (await dueBadge.textContent().catch(() => '')) === '⏰ 2026-11-02'), 'the card shows it on its face')
  await dueInput.fill('2020-01-01')
  check(await until(async () => (await dueBadge.getAttribute('class').catch(() => '')) === 'badge overdue'), 'a past date shows in the danger colour')
  const dueRed = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--red').trim())
  check(!!(await until(async () => (await dueBadge.evaluate(el => getComputedStyle(el).color)) === (await page.evaluate(c => {
    const probe = document.createElement('span')
    probe.style.color = c
    document.body.append(probe)
    const color = getComputedStyle(probe).color
    probe.remove()
    return color
  }, dueRed)))), `the theme's --red (${dueRed})`)
  await page.locator('.card-modal').getByRole('button', { name: 'Clear the due date' }).click()
  check(await until(() => !/^due:/m.test(readFileSync(descLinkCardFile, 'utf8'))), 'clearing it takes due: out of the card file')
  check(await until(async () => (await dueBadge.count()) === 0 && (await dueInput.inputValue()) === ''), 'and the ⏰ off the face')

  // The card modal is over the board: a click on its backdrop closes it, and the board is in reach.
  const backdropBox = await page.locator('.card-scrim').boundingBox()
  const modalBox = await cardModal.boundingBox()
  await page.mouse.click(backdropBox.x + 8, modalBox.y + 40)
  check(!!(await until(async () => (await cardModal.count()) === 0)), 'a click on the backdrop closes the card modal')

  // Ctrl+click selects; the bar's actions need two.
  const other = page.locator(`.kanban .card[data-card]:visible:not([data-card="${openId}"])`).first()
  const otherId = await other.getAttribute('data-card')
  await page.locator(`.kanban .card[data-card="${openId}"]`).click({ modifiers: ['ControlOrMeta'] })
  await other.click({ modifiers: ['ControlOrMeta'] })
  const bar = page.locator('.selection-bar')
  check(
    (await bar.locator('.sel-count').textContent()) === '2 selected' && (await page.locator(`.card.selected[data-card="${openId}"]`).count()) === 1,
    `Ctrl+click on ${openId} and ${otherId} selects both`,
  )
  check((await bar.getByRole('button', { name: 'Tackle ▾' }).count()) === 1, 'two selected cards offer Tackle')
  await other.click({ modifiers: ['ControlOrMeta'] })
  check(
    (await bar.locator('.sel-count').textContent()) === '1 selected' && (await bar.getByRole('button', { name: 'Link ▾' }).isDisabled()),
    'one selected card keeps the bar, Link greyed: a link needs two',
  )
  await bar.getByRole('button', { name: 'Tackle ▾' }).click()
  check(
    !!(await until(async () => (await page.locator('.ctx-menu').getByRole('menuitem', { name: 'In a terminal, in a worktree' }).count()) === 1)),
    "and its Tackle ▾ offers the card's own places",
  )
  await page.keyboard.press('Escape')
  await bar.getByRole('button', { name: 'Clear' }).click()
  check((await bar.count()) === 0, 'Clear empties the selection')

  // Shift-click selects a range in the board's order as shown (lists left to right, collapsed
  // ones and dividers left out), here from the card Ctrl+clicked, into the next list.
  const rangeCards = await page
    .locator('.kanban .column .card[data-card]')
    .evaluateAll(els => els.map(e => ({ id: e.dataset.card, list: e.closest('.column').dataset.list })))
  const rangeFrom = rangeCards.findIndex(c => c.id === openId)
  const rangeTo = rangeCards.findIndex((c, i) => i > rangeFrom && c.list !== rangeCards[rangeFrom].list) + 1
  const rangeWant = rangeCards.slice(rangeFrom, rangeTo + 1).map(c => c.id)
  await page.locator(`.kanban .card[data-card="${openId}"]`).click({ modifiers: ['ControlOrMeta'] })
  await page.locator(`.kanban .card[data-card="${rangeCards[rangeTo].id}"]`).click({ modifiers: ['Shift'] })
  const rangeGot = await page.locator('.kanban .card.selected').evaluateAll(els => els.map(e => e.dataset.card))
  check(
    rangeWant.length > 2 && rangeGot.length === rangeWant.length && rangeWant.every(id => rangeGot.includes(id)),
    `Shift-click from ${openId} selects the cards up to ${rangeCards[rangeTo].id} as shown (${rangeGot.join(',')})`,
  )
  check(await page.evaluate(() => getSelection().toString() === ''), 'and selects no text across them')
  await page.locator(`.kanban .card[data-card="${rangeWant[1]}"]`).click({ modifiers: ['ControlOrMeta'] })
  check(
    (await bar.locator('.sel-count').textContent()) === `${rangeWant.length - 1} selected` && (await page.locator(`.card.selected[data-card="${rangeWant[1]}"]`).count()) === 0,
    'Ctrl-click still toggles one card',
  )
  // A selected card's menu acts on the whole selection: tackle it or discuss it.
  const rangeN = rangeWant.length - 1
  await page.locator(`.kanban .card[data-card="${rangeWant[0]}"]`).click({ button: 'right' })
  const selMenu = page.locator('.ctx-menu')
  check(
    (await selMenu.getByRole('menuitem', { name: `Tackle the ${rangeN} selected` }).count()) === 1 &&
      (await selMenu.getByRole('menuitem', { name: `Discuss the ${rangeN} selected` }).count()) === 1,
    `a selected card's menu offers to tackle and to discuss the ${rangeN} selected`,
  )
  await selMenu.getByRole('menuitem', { name: `Discuss the ${rangeN} selected` }).hover()
  check(
    !!(await until(async () => (await selMenu.getByRole('menuitem', { name: 'In a terminal' }).count()) === 1)),
    'and the discussion opens in the places the bar offers',
  )
  await page.keyboard.press('Escape')
  check(
    !!(await until(async () => (await selMenu.count()) === 0)) && (await bar.locator('.sel-count').textContent()) === `${rangeN} selected`,
    'Escape closes the menu and keeps the selection',
  )
  // Link ▾ links every two selected cards once, each on one of its two cards; Unlink undoes it.
  const linkIds = rangeWant.filter((_, i) => i !== 1)
  const linkKey = await page.locator('.tab.active').getAttribute('title')
  const linksOf = () =>
    page.evaluate(async key => {
      const board = await window.corkboard.boards.load(key)
      return Object.fromEntries(board.cards.map(c => [c.id, { links: c.links, updated: c.updated }]))
    }, linkKey)
  const pairs = all => linkIds.flatMap((a, i) => linkIds.slice(i + 1).map(b => (all[a].links.includes(b) ? 1 : 0) + (all[b].links.includes(a) ? 1 : 0)))
  const beforeLink = await linksOf()
  await bar.getByRole('button', { name: 'Link ▾' }).click()
  await selMenu.getByRole('menuitem', { name: new RegExp(`^Link the ${rangeN} selected`) }).click()
  const linkedAll = await until(async () => {
    const all = await linksOf()
    return pairs(all).every(n => n === 1) ? all : null
  })
  check(!!linkedAll, `Link the ${rangeN} selected links every pair once (${linkedAll ? pairs(linkedAll).length : 0} pairs)`)
  check(
    !!linkedAll && linkIds.some(id => linkedAll[id].updated !== beforeLink[id].updated),
    'and stamps updated: on the cards it changes',
  )
  await page.locator(`.kanban .card[data-card="${rangeWant[0]}"]`).click({ button: 'right' })
  await selMenu.getByRole('menuitem', { name: `Unlink the ${rangeN} selected` }).click()
  const unlinkedAll = await until(async () => {
    const all = await linksOf()
    return pairs(all).every(n => n === 0) ? all : null
  })
  check(!!unlinkedAll, `a selected card's Unlink the ${rangeN} selected takes them away`)
  await bar.getByRole('button', { name: 'Clear' }).click()

  // ---- the selection's bar: at the board's foot, Move, Label and Archive for every card ----
  const selTitles = ['Selection one', 'Selection two', 'Selection three']
  const selIds = await page.evaluate(
    async ({ key, titles }) => {
      const ids = []
      for (const title of titles) ids.push((await window.corkboard.cards.create(key, { title, list: 'next' })).id)
      return ids
    },
    { key: mainKey(), titles: selTitles },
  )
  const selCard = id => page.locator(`.kanban .card[data-card="${id}"]`)
  const selFile = (id, board = MAIN) => path.join(root, board.path, 'cards', `${id}.md`)
  await selCard(selIds[2]).waitFor()
  await selCard(selIds[0]).click({ modifiers: ['ControlOrMeta'] })
  await selCard(selIds[1]).click({ modifiers: ['ControlOrMeta'] })
  const selPaneBox = await page.locator('.board-pane').boundingBox()
  const selBarBox = await bar.boundingBox()
  check(
    selBarBox.y > selPaneBox.y + selPaneBox.height * 0.75 && selPaneBox.y + selPaneBox.height - (selBarBox.y + selBarBox.height) < 40,
    `the bar floats at the foot of the board (${Math.round(selBarBox.y)} in ${Math.round(selPaneBox.y)}–${Math.round(selPaneBox.y + selPaneBox.height)})`,
  )
  check((await page.locator('.board-head .selection-bar').count()) === 0, 'not in the header')
  const barButtons = await bar.getByRole('button').allTextContents()
  check(
    barButtons.join('|') === 'Tackle ▾|Discuss ▾|Move ▾|Link ▾|Label ▾|Archive|Clear',
    `it offers Tackle, Discuss, Move, Link, Label, Archive and Clear (${barButtons.join(', ')})`,
  )
  // Label ▾: the boards' labels, or one typed; every selected card gets it.
  await bar.getByRole('button', { name: 'Label ▾' }).click()
  const selLabels = page.locator('.sel-labels')
  check((await selLabels.locator('.label-offer').first().textContent()).startsWith('bug'), "Label ▾ offers the board's labels, the most used first")
  await selLabels.locator('input').fill('triage')
  await selLabels.locator('input').press('Enter')
  check(
    !!(await until(() => selIds.slice(0, 2).every(id => readFileSync(selFile(id), 'utf8').includes('labels:\n  - triage\n')))) &&
      !readFileSync(selFile(selIds[2]), 'utf8').includes('triage'),
    'a label typed in Label ▾ goes on every selected card, and on no other',
  )
  check(!!(await until(async () => (await bar.locator('.sel-count').textContent()) === '2 selected')), 'and the selection stays')
  await bar.getByRole('button', { name: 'Label ▾' }).click()
  const triageOffer = selLabels.locator('.label-offer', { hasText: 'triage' })
  check((await triageOffer.isDisabled()) && (await triageOffer.textContent()).includes('✓'), 'a label every selected card has is ticked and greyed')
  await selLabels.locator('input').press('Escape')
  check((await selLabels.count()) === 0 && (await bar.count()) === 1, 'Escape closes Label ▾ and keeps the selection')
  // Move ▾: the board's lists, its map, another board's lists.
  await bar.getByRole('button', { name: 'Move ▾' }).click()
  const selBarMenu = page.locator('.ctx-menu')
  check(await selBarMenu.getByRole('menuitem', { name: 'Next up' }).isDisabled(), "Move ▾ greys the list they're all in")
  const selMenuBox = await selBarMenu.first().boundingBox()
  check(selMenuBox.y + selMenuBox.height <= selBarBox.y + 2, 'and opens above the bar')
  await selBarMenu.getByRole('menuitem', { name: 'Map only (idea)' }).click()
  check(
    !!(await until(() => selIds.slice(0, 2).every(id => /^list: null$/m.test(readFileSync(selFile(id), 'utf8'))))),
    'Move ▾ › Map only (idea) takes every selected card off the lists',
  )
  await bar.getByRole('button', { name: 'Move ▾' }).click()
  await selBarMenu.getByRole('menuitem', { name: 'Another board' }).hover()
  // "Parent / Child", behind the project's name when there are several.
  const storyItem = page.locator('.ctx-menu [role="menuitem"]').filter({ has: page.locator('.ctx-label', { hasText: new RegExp(`${MAIN.title} / ${STORY.title}$`) }) })
  await storyItem.hover()
  await itemNamed('Crew').click()
  check(
    // A move writes the card on its new board before it deletes the old file: wait for both.
    !!(await until(() =>
      selIds.slice(0, 2).every(id => existsSync(selFile(id, STORY)) && readFileSync(selFile(id, STORY), 'utf8').includes('list: crew') && !existsSync(selFile(id))),
    )),
    `Move ▾ › Another board moves every selected card to that board's list (${STORY.title} › Crew)`,
  )
  // A selection in a child board's preview: the bar counts it with the board's, Escape clears both.
  const storyCrew = page.locator(`.board-preview[data-board$=":${STORY.path}"] .preview-list[data-list="crew"]`)
  await until(async () => (await storyCrew.locator(`.card[data-card="${selIds[1]}"]`).count()) === 1)
  check(!!(await until(async () => (await bar.count()) === 0)), 'the cards gone to another board leave the selection')
  await storyCrew.locator(`.card[data-card="${selIds[0]}"]`).click({ modifiers: ['ControlOrMeta'] })
  check(
    !!(await until(async () => (await bar.locator('.sel-count').textContent().catch(() => '')) === '1 selected')),
    "a card Ctrl-clicked in a preview shows the board's bar",
  )
  await storyCrew.locator(`.card[data-card="${selIds[1]}"]`).click({ modifiers: ['ControlOrMeta'] })
  await selCard(selIds[2]).click({ modifiers: ['ControlOrMeta'] })
  check(
    !!(await until(async () => (await bar.locator('.sel-count').textContent()) === '3 selected')) && (await bar.locator('.sel-where').textContent()) === 'on 2 boards',
    `a selection on the board and in its preview counts both, and says so (${await bar.textContent()})`,
  )
  await bar.getByRole('button', { name: 'Tackle ▾' }).click()
  check(
    (await selBarMenu.locator('.ctx-heading').first().textContent()) === 'One board at a time' &&
      (await itemNamed(MAIN.title).count()) === 1 &&
      (await itemNamed(STORY.title).count()) === 1,
    'across boards, Tackle ▾ names each board',
  )
  await page.keyboard.press('Escape')
  await until(async () => (await selBarMenu.count()) === 0)
  await page.keyboard.press('Escape')
  check(
    !!(await until(async () => (await bar.count()) === 0 && (await page.locator('.kanban .card.selected').count()) === 0)),
    "Escape clears the selection, the preview's with the board's",
  )
  // Archive: every selected card, on either board.
  await storyCrew.locator(`.card[data-card="${selIds[0]}"]`).click({ modifiers: ['ControlOrMeta'] })
  await storyCrew.locator(`.card[data-card="${selIds[1]}"]`).click({ modifiers: ['ControlOrMeta'] })
  await selCard(selIds[2]).click({ modifiers: ['ControlOrMeta'] })
  await until(async () => (await bar.locator('.sel-count').textContent().catch(() => '')) === '3 selected')
  const selFiles = [selFile(selIds[0], STORY), selFile(selIds[1], STORY), selFile(selIds[2])]
  // Where each card is: its list and its place in it, which Undo brings it back to.
  const placeOf = f => readFileSync(f, 'utf8').split('\n').filter(l => /^(list|pos): /.test(l)).join()
  const placesBefore = selFiles.map(placeOf)
  const updatedOf = f => readFileSync(f, 'utf8').match(/^updated: (.*)$/m)?.[1]
  await bar.getByRole('button', { name: 'Archive', exact: true }).click()
  check(
    !!(await until(() => selFiles.every(f => /^archived: true$/m.test(readFileSync(f, 'utf8'))))),
    'Archive archives every selected card, in the preview and on the board',
  )
  check(!!(await until(async () => (await bar.count()) === 0)), 'and the bar goes with them')
  // The toast offers Undo: the three cards come back, unarchived, where they were.
  const archiveToast = page.locator('.toast', { hasText: 'Archived 3 cards' })
  check(!!(await until(async () => (await archiveToast.getByRole('button', { name: 'Undo' }).count()) === 1)), 'the toast says so, with Undo')
  const updatedArchived = selFiles.map(updatedOf)
  await archiveToast.getByRole('button', { name: 'Undo' }).click()
  check(
    !!(await until(() => selFiles.every(f => !/^archived:/m.test(readFileSync(f, 'utf8'))))),
    'Undo unarchives exactly those cards',
  )
  check(
    JSON.stringify(selFiles.map(placeOf)) === JSON.stringify(placesBefore),
    `in their lists and places (${selFiles.map(placeOf).join(' / ')})`,
  )
  check(selFiles.every((f, i) => updatedOf(f) && updatedOf(f) !== updatedArchived[i]), 'stamping updated, as any change does')
  check(
    !!(await until(async () => (await selCard(selIds[2]).count()) === 1 && (await storyCrew.locator(`.card[data-card="${selIds[0]}"]`).count()) === 1)),
    'and they are back on the board and in its preview',
  )
  check(!!(await until(async () => (await page.locator('.toast', { hasText: 'Restored 3 cards' }).count()) === 1)), 'with a toast that says so')
  // Archived again, for the rest of the run.
  await storyCrew.locator(`.card[data-card="${selIds[0]}"]`).click({ modifiers: ['ControlOrMeta'] })
  await storyCrew.locator(`.card[data-card="${selIds[1]}"]`).click({ modifiers: ['ControlOrMeta'] })
  await selCard(selIds[2]).click({ modifiers: ['ControlOrMeta'] })
  await until(async () => (await bar.locator('.sel-count').textContent().catch(() => '')) === '3 selected')
  await bar.getByRole('button', { name: 'Archive', exact: true }).click()
  await until(() => selFiles.every(f => /^archived: true$/m.test(readFileSync(f, 'utf8'))))
  await until(async () => (await bar.count()) === 0)

  // ---- tackling a selection asks first: the session's order, the waits, the folders to trust ----
  const otherTodo = await page
    .locator('.column[data-list="todo"] .card[data-card]')
    .evaluateAll((els, skip) => els.map(e => e.dataset.card).find(id => !skip.includes(id)), [ORDERED.first, ORDERED.then])
  await selCard(otherTodo).click({ modifiers: ['ControlOrMeta'] })
  await selCard(ORDERED.then).click({ modifiers: ['ControlOrMeta'] })
  await bar.getByRole('button', { name: 'Tackle ▾' }).click()
  await page.locator('.ctx-menu').getByRole('menuitem', { name: /In a terminal, one session/ }).click()
  const tackleAsk = appDialogs().filter({ hasText: 'Tackle 2 cards' })
  check(!!(await until(async () => (await tackleAsk.count()) === 1)), 'Tackle ▾ on a selection opens a confirmation')
  const askRows = await tackleAsk.locator('.tackle-sessions li').allTextContents()
  check(
    askRows.length === 1 && askRows[0].startsWith('In order') && askRows[0].includes(otherTodo) && askRows[0].includes(ORDERED.then),
    `which says the one session works them in order (${askRows.join(' / ')})`,
  )
  check(
    (await tackleAsk.locator('.tackle-waits').textContent()).includes(`${ORDERED.then} waits on ${ORDERED.first}`),
    `and that ${ORDERED.then} waits on ${ORDERED.first}, outside the tackle`,
  )
  check(
    (await tackleAsk.locator('.tackle-trust').textContent()).includes(root) && (await tackleAsk.getByRole('button', { name: /^Trust (it|them)$/ }).count()) === 1,
    'and offers to trust the board repo, which Claude Code has not trusted yet',
  )
  await tackleAsk.getByRole('button', { name: 'Cancel' }).click()
  check(!!(await until(async () => (await tackleAsk.count()) === 0)) && sessionCalls().length === 0, 'Cancel starts nothing')
  check((await bar.locator('.sel-count').textContent()) === '2 selected', 'and keeps the selection')
  await bar.getByRole('button', { name: 'Clear' }).click()

  // The card opens again for what follows.
  await page.locator(`.kanban .card[data-card="${openId}"]`).click()
  await cardModal.waitFor()

  // ---- images: pastedImage or droppedImage into the description, saved beside the card ----
  // A paste and a drop as the page gets them, with a PNG the page draws: small (kept as it is) or
  // a big one of noise, which no compression shrinks under 1 MB (scaled down to WebP).
  const imageEvent = (selector, kind, big) =>
    page.locator(selector).evaluate(
      async (el, { kind, big }) => {
        const side = big ? 1600 : 24
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = side
        const ctx = canvas.getContext('2d')
        if (big) {
          const data = ctx.createImageData(side, side)
          for (let i = 0; i < data.data.length; i++) data.data[i] = i % 4 === 3 ? 255 : Math.floor(Math.random() * 256)
          ctx.putImageData(data, 0, 0)
        } else {
          ctx.fillStyle = '#d9645b'
          ctx.fillRect(0, 0, side, side)
        }
        const blob = await new Promise(r => canvas.toBlob(r, 'image/png'))
        const dt = new DataTransfer()
        dt.items.add(new File([blob], 'shot.png', { type: 'image/png' }))
        const init = { bubbles: true, cancelable: true }
        el.dispatchEvent(kind === 'paste' ? new ClipboardEvent('paste', { ...init, clipboardData: dt }) : new DragEvent('drop', { ...init, dataTransfer: dt }))
        return blob.size
      },
      { kind, big },
    )
  const imageCardFile = path.join(root, MAIN.path, 'cards', `${openId}.md`)
  const imagesDir = path.join(root, MAIN.path, 'cards', openId)
  const imageLinks = () => [...readFileSync(imageCardFile, 'utf8').matchAll(/!\[\]\(([^)]+)\)/g)].map(m => m[1])
  await page.locator('.card-modal .section-head').getByRole('button', { name: 'Edit', exact: true }).click()
  // The description's editor (CodeMirror): its text, and a selection set in it, as the textarea's were.
  const bodyInput = page.locator('.card-modal .body-input .cm-editor')
  const bodyText = () => bodyInput.evaluate(el => el.cmView.state.doc.toString())
  const bodySelect = (from, to = from) =>
    bodyInput.evaluate(
      (el, [a, b]) => {
        const view = el.cmView
        const len = view.state.doc.length
        view.dispatch({ selection: { anchor: a < 0 ? len + a + 1 : a, head: b < 0 ? len + b + 1 : b } })
        view.focus()
      },
      [from, to],
    )
  // A right-click in the description gets the native edit menu (CORK-233).
  await bodySelect(0)
  const bodyMenu = await editMenuOn(page.locator('.card-modal .body-input .cm-content'))
  check(['Cut', 'Copy', 'Paste', 'Select all'].every(l => bodyMenu?.includes(l)), `a right-click in the description offers the edit menu (${JSON.stringify(bodyMenu)})`)
  // The right-click put the page's selection where it clicked, and the editor can read it in after
  // a selection set at once: set it until it stays at the top.
  await until(async () => {
    await bodySelect(0)
    await sleep(50)
    return bodyInput.evaluate(el => el.cmView.state.selection.main.head === 0)
  })
  await imageEvent('.card-modal .body-input .cm-content', 'paste', false)
  const pastedImage = await until(() => imageLinks()[0])
  check(new RegExp(`^${openId}/[0-9a-f]{16}\\.png$`).test(pastedImage ?? ''), `a pasted image is written into the description at the cursor: ${pastedImage}`)
  const pastedBody = await bodyText()
  check(!!pastedImage && pastedBody.startsWith(`![](${pastedImage})\n`), `at the top, where the cursor was, on a line of its own (${JSON.stringify(pastedBody.slice(0, 120))})`)
  check(!!pastedImage && existsSync(path.join(root, MAIN.path, 'cards', pastedImage)), `and saved beside the card, in cards/${openId}/`)
  await page.locator('.card-modal .section-head').getByRole('button', { name: 'Preview', exact: true }).click()
  const bigSize = await imageEvent('.card-modal .markdown', 'drop', true)
  const droppedImage = await until(() => imageLinks()[1], 20000)
  check(bigSize > 1024 * 1024 && /\.webp$/.test(droppedImage ?? ''), `a ${(bigSize / 1048576).toFixed(1)} MB image dropped on the description goes at its end, scaled down to WebP: ${droppedImage}`)
  check(!!droppedImage && statSync(path.join(root, MAIN.path, 'cards', droppedImage)).size <= 1024 * 1024, 'under 1 MB')
  check(!!(await until(async () => (await page.locator('.toast').textContent().catch(() => '')).includes('Scaled the image down'))), 'and the app says it scaled it')
  const shown = () => page.locator('.card-modal .markdown img').evaluateAll(imgs => imgs.map(i => ({ src: i.src, w: i.naturalWidth })))
  const loaded = await until(async () => {
    const imgs = await shown()
    return imgs.length === 2 && imgs.every(i => i.w > 0) ? imgs : null
  })
  check(!!loaded && loaded.every(i => i.src.startsWith('card-image://')), `the description shows both through the app's protocol (${JSON.stringify(loaded ?? (await shown()))})`)
  // One the description names that this machine lacks (not pulled yet) is a placeholder.
  writeFileSync(imageCardFile, readFileSync(imageCardFile, 'utf8').replace(`![](${pastedImage})`, `![](${pastedImage}) ![](${openId}/not-pulled-yet.png)`))
  check(!!(await until(async () => (await page.locator('.card-modal .image-missing').count()) === 1)), 'an image not on this machine yet shows a placeholder with its path')
  // The protocol serves nothing outside a board repo, nor a file of the repo that is no image.
  writeFileSync(path.join(scratch, 'outside.png'), readFileSync(path.join(root, MAIN.path, 'cards', pastedImage)))
  const projectOfTab = mainKey().split(':')[0]
  const refused = await page.evaluate(
    urls => Promise.all(urls.map(src => new Promise(r => Object.assign(new Image(), { onload: () => r(`loaded ${src}`), onerror: () => r(null), src })))),
    [`card-image://${projectOfTab}/..%2Foutside.png`, `card-image://${projectOfTab}/%2E%2E/outside.png`, `card-image://${projectOfTab}/${MAIN.path}/board.json`, `file://${path.join(scratch, 'outside.png')}`],
  )
  check(refused.every(r => r === null), `paths out of the repo, a file that is no image and file: load nothing (${refused.filter(Boolean).join(', ') || 'none loaded'})`)
  check(!!(await until(() => execFileSync('git', ['log', '--format=%B', '-8'], { cwd: root }).toString().includes(`Add an image to ${openId}`), 8000)), 'the board repo commits the images')
  check(readdirSync(imagesDir).every(n => !n.endsWith('.tmp')), 'and leaves no temporary file beside them')

  // ---- the description's formatting help: lists that carry on, Slack's shortcuts, the toolbar ----
  await page.locator('.card-modal .section-head').getByRole('button', { name: 'Edit', exact: true }).click()
  const bodyBefore = await bodyText()
  await bodySelect(-1)
  await page.keyboard.press('Enter')
  await page.keyboard.type('- milk')
  await page.keyboard.press('Enter')
  await page.keyboard.type('eggs')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('1. one')
  await page.keyboard.press('Enter')
  await page.keyboard.type('two')
  const typedList = (await bodyText()).slice(bodyBefore.length)
  check(typedList === '\n- milk\n- eggs\n\n1. one\n2. two', `Enter in a list starts the next item, numbered, and on an empty one ends the list (${JSON.stringify(typedList)})`)
  await bodySelect(-4, -1)
  await page.keyboard.press('ControlOrMeta+b')
  check((await bodyText()).endsWith('2. **two**'), 'Ctrl+B makes the selection bold')
  check((await page.locator('.card-modal .body-input .cm-md-strong').count()) > 0, 'and the box draws it bold as it is typed (CORK-232)')
  await page.keyboard.press('ControlOrMeta+z')
  check((await bodyText()).endsWith('2. two'), 'and Ctrl+Z takes it back in one step')
  const quoteButton = page.locator('.card-modal .format-bar').getByRole('button', { name: 'Quote' })
  check((await quoteButton.getAttribute('title')) === `Quote (${process.platform === 'darwin' ? 'Cmd' : 'Ctrl'}+Shift+9)`, 'the toolbar names each format and its shortcut')
  await quoteButton.click()
  check((await bodyText()).endsWith('\n> 2. two'), 'and its button formats the line the cursor is on')
  const shownHeading = await bodyInput.evaluate(el => {
    const view = el.cmView
    view.dispatch({ changes: { from: 0, insert: '# A heading\n\n' }, selection: { anchor: view.state.doc.length + 13 } })
    const line = el.querySelector('.cm-md-h1')
    return { text: line?.textContent, big: line ? parseFloat(getComputedStyle(line).fontSize) : 0 }
  })
  check(shownHeading.text === 'A heading' && shownHeading.big > 13, `a heading off the cursor's line reads large, its # hidden (${JSON.stringify(shownHeading)})`)
  await shot('04d-description-editing')
  // A bullet shows as soon as its `- ` is typed, the cursor still on its line (CORK-275).
  await bodyInput.evaluate(el => {
    const view = el.cmView
    const end = view.state.doc.length
    view.dispatch({ changes: { from: end, insert: '\n\nA line\n' }, selection: { anchor: end + 9 } })
    view.focus()
  })
  await page.keyboard.type('- ')
  const lastLines = () =>
    bodyInput.evaluate(el => {
      const last = [...el.querySelectorAll('.cm-line')].at(-1)
      const prev = last?.previousElementSibling
      return { text: last?.textContent, bullet: !!last?.querySelector('.cm-md-bullet'), heading: !!prev?.classList.contains('cm-md-h2'), doc: el.cmView.state.doc.toString().slice(-12), focus: el.cmView.hasFocus }
    })
  const typedBullet = await until(async () => {
    const l = await lastLines()
    return l.bullet && !l.heading ? l : null
  })
  check(!!typedBullet && !typedBullet.text.includes('-'), `a "- " typed on a new line shows its bullet at once, the line above no heading (${JSON.stringify(typedBullet ?? (await lastLines()))})`)
  // An image stays the picture with the cursor on its line; a click selects it, a double-click opens it.
  const imageMd = `![](${pastedImage})`
  const imageAt = (await bodyText()).indexOf(imageMd)
  await bodySelect(imageAt)
  const pastedBox = page.locator('.card-modal .body-input .cm-md-imagebox').first()
  check(
    !!(await until(async () => (await pastedBox.locator('img').count()) === 1)) && !(await bodyInput.evaluate(el => el.querySelector('.cm-content').textContent.includes(']('))),
    "an image in the box stays the picture with the cursor on its line, not its Markdown",
  )
  await pastedBox.locator('img').click()
  const picked = await until(async () => {
    const r = await bodyInput.evaluate(el => el.cmView.state.selection.main)
    return r.from === imageAt && r.to === imageAt + imageMd.length && (await pastedBox.getAttribute('class')).includes('selected') ? r : null
  })
  check(!!picked, `a click on it selects its Markdown whole, the picture outlined (${JSON.stringify(await bodyInput.evaluate(el => el.cmView.state.selection.main))})`)
  await page.keyboard.press('Backspace')
  check(!(await bodyText()).includes(imageMd), 'and Backspace takes it out')
  await page.keyboard.press('ControlOrMeta+z')
  check((await bodyText()).includes(imageMd), 'Ctrl+Z brings it back')
  await page.locator('.card-modal .body-input .cm-md-imagebox img').first().dblclick()
  check(!!(await until(async () => (await page.locator('.lightbox img').count()) === 1)), 'a double-click on it opens it in the lightbox')
  await page.keyboard.press('Escape')
  check(!!(await until(async () => (await page.locator('.lightbox').count()) === 0)), 'which Escape closes')
  // The arrows stop on an image as on a line of text, highlighting it, and two on lines back to back
  // follow each other with no empty row between them (CORK-277).
  await bodyInput.evaluate(
    (el, text) => {
      const view = el.cmView
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: 3 }, scrollIntoView: true })
      view.focus()
    },
    `Above\n${imageMd}\n${imageMd}\nBelow`,
  )
  const bodyBoxes = page.locator('.card-modal .body-input .cm-md-imagebox')
  await until(async () => (await bodyBoxes.count()) === 2 && (await bodyBoxes.locator('img').evaluateAll(imgs => imgs.every(i => i.naturalWidth > 0))))
  // The line the cursor is on, and which of the two images are outlined.
  const imageStop = () =>
    bodyInput.evaluate(el => {
      const { state } = el.cmView
      const lit = [...el.querySelectorAll('.cm-md-imagebox')].map(b => (b.classList.contains('selected') ? 'on' : 'off')).join(' ')
      return `${state.doc.lineAt(state.selection.main.head).number}: ${lit}`
    })
  const stops = async (key, times) => {
    const seen = []
    for (let i = 0; i < times; i++) {
      await page.keyboard.press(key)
      seen.push(await imageStop())
    }
    return seen.join(', ')
  }
  const down = await stops('ArrowDown', 3)
  check(down === '2: on off, 3: off on, 4: off off', `the cursor moving down stops on each image in turn, highlighted (${down})`)
  const up = await stops('ArrowUp', 3)
  check(up === '3: off on, 2: on off, 1: off off', `and moving up (${up})`)
  await page.keyboard.press('End')
  const right = await stops('ArrowRight', 3)
  check(right === '2: on off, 3: off on, 4: off off', `and moving right from the end of the line above (${right})`)
  const rows = await bodyInput.evaluate(el =>
    [...el.querySelectorAll('.cm-md-imageline')].map(line => Math.round(line.getBoundingClientRect().height - line.querySelector('.cm-md-imagebox').getBoundingClientRect().height)),
  )
  check(rows.length === 2 && rows.every(extra => extra <= 1), `an image's line is as tall as the image, no empty row around it (${rows.join(', ')} px more)`)
  await stops('ArrowUp', 2)
  await page.keyboard.press('Enter')
  await page.keyboard.type('between')
  check((await bodyText()) === `Above\n${imageMd}\nbetween\n${imageMd}\nBelow`, `Enter on an image starts a line under it (${JSON.stringify(await bodyText())})`)
  await bodyInput.evaluate((el, text) => el.cmView.dispatch({ changes: { from: 0, to: el.cmView.state.doc.length, insert: text } }), bodyBefore)
  await page.locator('.card-modal .section-head').getByRole('button', { name: 'Preview', exact: true }).click()

  // ---- a cover: one of the description's images, picked in the card modal, on the card's face ----
  const coverChoices = page.locator('.card-modal .covers .cover-choice')
  check((await coverChoices.count()) === 5, `the card modal offers the description's images as covers, None, and Add an image (${await coverChoices.count()})`)
  await page.locator('.card-modal').getByRole('button', { name: `Cover ${droppedImage}` }).click()
  check(!!(await until(() => readFileSync(imageCardFile, 'utf8').includes(`\ncover: ${droppedImage}\n`))), `picking one writes cover: ${droppedImage} into the card file`)
  const faceCover = page.locator(`.card[data-card="${openId}"] .card-cover`)
  const coverBox = await until(async () => {
    const box = await faceCover.evaluate(img => ({ w: img.naturalWidth, h: img.getBoundingClientRect().height, card: img.closest('.card').getBoundingClientRect().width, width: img.getBoundingClientRect().width })).catch(() => null)
    return box && box.w > 0 ? box : null
  })
  check(!!coverBox && coverBox.h <= 140 && Math.abs(coverBox.width - coverBox.card) <= 2, `the card's face shows it across its top, at most 140 px tall (${JSON.stringify(coverBox)})`)
  check(!!(await until(async () => (await page.locator('.card-modal .cm-cover img').count()) === 1)), 'and the card modal, as a banner')
  await shot('04b-card-cover')

  // ---- the lightbox: a card's images whole, over the window, stepped through in their order ----
  // The description names the pasted image, the one not pulled yet, then the dropped one (the cover).
  const lightbox = page.locator('.lightbox')
  const lbState = () =>
    lightbox
      .evaluate(el => {
        const img = el.querySelector('.lb-stage img')
        return {
          name: el.querySelector('.lb-name')?.textContent,
          count: el.querySelector('.lb-count')?.textContent,
          w: img?.naturalWidth ?? 0,
          fits: !img || (img.getBoundingClientRect().width <= innerWidth && img.getBoundingClientRect().height <= innerHeight),
          missing: !!el.querySelector('.lb-missing'),
        }
      })
      .catch(() => null)
  const lbShows = (name, count) => until(async () => {
    const s = await lbState()
    return s && s.name === name && s.count === count && (s.missing || s.w > 0) ? s : null
  })
  const baseName = src => src.split('/').at(-1)
  await page.locator('.card-modal .markdown img.zoomable').first().click()
  const lbFirst = await lbShows(baseName(pastedImage), '1 of 3')
  check(!!lbFirst && lbFirst.fits, `a click on an image of the description opens it in the lightbox, with its name and 1 of 3 (${JSON.stringify(lbFirst ?? (await lbState()))})`)
  check((await page.locator('.card-modal .body-input').count()) === 0, 'and leaves the description unedited')
  await page.keyboard.press('ArrowRight')
  check(!!(await lbShows('not-pulled-yet.png', '2 of 3'))?.missing, '→ steps to the next image, one not here yet saying so')
  await page.keyboard.press('ArrowRight')
  const lbThird = await lbShows(baseName(droppedImage), '3 of 3')
  check(!!lbThird && lbThird.fits, `and to the third, the big one fitted to the window (${JSON.stringify(lbThird ?? (await lbState()))})`)
  // Past its fade in, so the picture shows it at rest.
  await page.waitForTimeout(250)
  await shot('04c-lightbox')
  await page.keyboard.press('Escape')
  check(!!(await until(async () => (await lightbox.count()) === 0)) && (await page.locator('.card-modal').count()) === 1, 'Escape closes the lightbox, and the card stays open')
  await page.locator('.card-modal .cm-cover').click()
  check(!!(await lbShows(baseName(droppedImage), '3 of 3')), 'a click on the cover banner opens the cover, at its place among the images')
  await lightbox.getByRole('button', { name: 'Next image' }).click()
  check(!!(await lbShows(baseName(pastedImage), '1 of 3')), 'the next button steps on, from the last round to the first')
  await lightbox.locator('.lb-stage').click({ position: { x: 4, y: 4 } })
  check(!!(await until(async () => (await lightbox.count()) === 0)) && (await page.locator('.card-modal').count()) === 1, 'a click on the scrim closes it, the card still open')
  await page.locator('.card-modal').getByRole('button', { name: `Open ${pastedImage}` }).click()
  check(!!(await lbShows(baseName(pastedImage), '1 of 3')), "a cover's magnifier in the picker opens that image")
  await lightbox.getByRole('button', { name: 'Close the image' }).click()
  check(!!(await until(async () => (await lightbox.count()) === 0)), '× closes it')
  check(readFileSync(imageCardFile, 'utf8').includes(`\ncover: ${droppedImage}\n`), 'and the magnifier left the cover as it was')

  await page.locator('.card-modal .covers').getByRole('button', { name: 'None' }).click()
  check(!!(await until(() => !readFileSync(imageCardFile, 'utf8').includes('cover:'))) && (await until(async () => (await faceCover.count()) === 0)), 'None takes the cover off the card and its face')
  // A card with no image in its description still has Cover: Add an image picks a file, saved
  // beside the card and made its cover, the description left as it was.
  const plainCoverId = await page.locator('.card', { hasText: 'Fix the airlock' }).first().getAttribute('data-card')
  const plainCoverFile = path.join(root, MAIN.path, 'cards', `${plainCoverId}.md`)
  const plainCoverBody = readFileSync(plainCoverFile, 'utf8').split(/^---$/m).slice(2).join('---')
  await closeCard()
  await page.locator(`.card[data-card="${plainCoverId}"]`).click()
  await page.locator('.card-modal .card-id', { hasText: plainCoverId }).waitFor()
  check(!plainCoverBody.includes('![') && (await page.locator('.card-modal .covers .cover-choice').count()) === 2, `${plainCoverId}, with no image in its description, offers None and Add an image under Cover`)
  await page.locator('.card-modal input[aria-label="Cover image file"]').setInputFiles(path.join(root, MAIN.path, 'cards', pastedImage))
  const plainCover = await until(() => readFileSync(plainCoverFile, 'utf8').match(new RegExp(`\\ncover: (${plainCoverId}/[0-9a-f]+\\.\\w+)\\n`))?.[1])
  check(!!plainCover && existsSync(path.join(root, MAIN.path, 'cards', plainCover ?? '-')), `Add an image saves the file beside ${plainCoverId} and makes it the cover (${plainCover})`)
  check(!readFileSync(plainCoverFile, 'utf8').includes('!['), 'and leaves the description without it')
  check(!!(await until(async () => (await page.locator(`.card[data-card="${plainCoverId}"] .card-cover`).count()) === 1)), "the card's face shows it")
  await page.locator('.card-modal .covers').getByRole('button', { name: 'None' }).click()
  check(!!(await until(() => !readFileSync(plainCoverFile, 'utf8').includes('cover:'))), 'None takes it off again')
  await closeCard()
  await page.locator(`.card[data-card="${openId}"]`).click()
  await page.locator('.card-modal .card-id', { hasText: openId }).waitFor()

  await page.keyboard.press('Control+f')
  check(await page.locator('.filter').evaluate(el => el === document.activeElement), 'Ctrl+F focuses the filter')

  // Labels: pills on the faces, a click filters by exactly one, the card modal adds and removes them.
  await closeCard()
  const facePills = async id => page.locator(`.card[data-card="${id}"] .card-labels .label-name`).allTextContents()
  check((await facePills(TO_FIX)).join() === LABELS[TO_FIX].join(), `${TO_FIX}'s face shows its labels as pills (${await facePills(TO_FIX)})`)
  const pillColours = await page.locator(`.card[data-card="${TO_FIX}"] .label-pill`).evaluateAll(els => els.map(el => getComputedStyle(el).backgroundColor))
  check(pillColours.length === 2 && pillColours[0] !== pillColours[1], `each label has a colour of its own (${pillColours})`)
  await page.locator(`.card[data-card="${TO_FIX}"] .label-name`, { hasText: 'bug' }).click()
  check((await page.locator('.filter').inputValue()) === 'label:bug', 'a click on a pill filters by that label')
  check((await page.locator('.card-modal').count()) === 0, 'and opens nothing')
  const shownCards = async () => (await page.locator('.kanban .card[data-card]').evaluateAll(els => els.map(el => el.dataset.card))).sort().join()
  check(!!(await until(async () => (await shownCards()) === [TO_FIX, COMMITTED].sort().join())), `only the cards labelled bug show (${await shownCards()})`)
  await page.locator(`.card[data-card="${TO_FIX}"] .label-name`, { hasText: 'bug' }).click()
  check((await page.locator('.filter').inputValue()) === '', 'a second click clears the filter')
  await page.locator('.segmented').getByRole('tab', { name: 'Table' }).click()
  const tableLabels = await page.locator('.table-view tr', { hasText: COMMITTED }).locator('.labels-cell .label-name').allTextContents()
  check(tableLabels.join() === LABELS[COMMITTED].join(), `the table has a Labels column (${tableLabels})`)
  await page.locator('.segmented').getByRole('tab', { name: 'Board' }).click()
  await page.locator('.filter').fill(COMMITTED)
  await page.locator(`.card[data-card="${COMMITTED}"]`).first().click()
  await page.locator('.card-modal .card-id', { hasText: COMMITTED }).waitFor()
  await page.locator('.card-modal .label-add').click()
  const offers = await page.locator('.card-modal .label-offer').allTextContents()
  check(offers.join() === 'rover', `+ Label offers the board's labels the card hasn't (${offers})`)
  await page.locator('.card-modal .label-picker input').fill('ROVER')
  await page.locator('.card-modal .label-picker input').press('Enter')
  await page.locator('.card-modal .labels-row').getByRole('button', { name: 'Remove the label audio' }).click()
  const committedFile = path.join(root, MAIN.path, 'cards', `${COMMITTED}.md`)
  check(
    !!(await until(() => readFileSync(committedFile, 'utf8').includes('labels:\n  - bug\n  - rover\n'))),
    "a label typed in another case takes the board's spelling, and × takes one off",
  )
  await page.locator('.filter').fill('')

  // COMMITTED has a commit in the scratch code repo.
  await closeCard()
  await page.locator('.filter').fill(COMMITTED)
  // The board draws its cards again for the filter, and a click on one being replaced opens
  // nothing: click until the card is open.
  const committedOpen = async () => (await page.locator('.card-modal .card-id', { hasText: COMMITTED }).count()) === 1
  await until(async () => {
    if (await committedOpen()) return true
    await page.locator(`.card[data-card="${COMMITTED}"]`).first().click({ timeout: 2000 }).catch(() => {})
    await sleep(300)
    return committedOpen()
  }, 15000)
  await showCommits()
  check((await until(async () => (await page.locator('.card-modal .commits li').count()) === 1)) === true, `${COMMITTED} lists its Card: commit`)
  check((await page.locator(`.card[data-card="${COMMITTED}"] .badge.commit`).count()) === 1, 'the card face shows the commit badge')
  await page.locator('.card-modal .commits li').first().hover()
  await page.locator('.card-modal .commits .copy-sha').click()
  const sha = await app.evaluate(({ clipboard }) => clipboard.readText())
  check(/^[0-9a-f]{40}$/.test(sha), `the commit's Copy put its full SHA on the clipboard: ${sha}`)
  await app.evaluate(({ clipboard }) => clipboard.writeText(''))
  await page.locator('.card-modal .commits .commit-line').click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Copy short SHA' }).click()
  const short = await app.evaluate(({ clipboard }) => clipboard.readText())
  check(!!short && sha.startsWith(short) && short.length < 40, `its menu's Copy short SHA put ${short} on the clipboard`)
  await page.locator('.filter').fill('')

  const tackleId = (await page.locator('.card-modal .card-id').textContent()).trim()
  // ---- the --add-dir folders' trust: asked once, in a claude started where the answer is kept ----
  await page.locator('.card-modal').getByRole('button', { name: 'Tackle', exact: true }).click()
  const trustDialog = page.getByRole('dialog').filter({ hasText: 'Trust this folder for Claude once?' })
  check(!!(await until(async () => (await trustDialog.count()) === 1)), 'a tackle handed a folder the account does not trust offers to trust it first')
  check((await trustDialog.textContent())?.includes(root) ?? false, 'naming the board repo')
  await trustDialog.getByRole('button', { name: 'Trust it' }).click()
  const trustTab = page.locator('.session-row', { hasText: `Trust: ${path.basename(root)}` })
  check(!!(await until(async () => (await trustTab.count()) === 1)), 'Trust it opens a terminal tab for the folder')
  const trustText = await until(async () => {
    const t = (await page.locator('.xterm-host:visible .xterm-rows').textContent()) ?? ''
    return t.includes('FAKE CLAUDE') ? t : ''
  }, 15000)
  // The terminal shows the folder in long names; a Windows runner's temp folder is an 8.3 short
  // name (RUNNER~1), which only the native realpath expands, and Windows paths ignore case.
  const fold = s => (process.platform === 'win32' ? s.toLowerCase() : s).replace(/\s/g, '')
  check(
    trustText.includes('prompt=none') && fold(trustText).includes(fold(realpathSync.native(root))),
    `running a bare claude in it (${trustText.trim().slice(0, 200)})`,
  )
  check(sessionCalls().length === 0, 'and starts no session')
  await until(async () => (await trustTab.getAttribute('class'))?.includes('exited'))
  await trustTab.click({ button: 'middle' })
  await until(async () => (await trustTab.count()) === 0)
  // It was the only session: its tab gone, the window goes back to the board, the card still open there.
  check(
    (await page.locator('.session-row').count()) === 0 && !!(await until(() => boardInFront(page))),
    "the last session's tab leaving the bar takes the window back to the board",
  )
  check(
    !!(await until(async () => (await page.locator('.tabbar .tab-row').count()) === 1 && (await page.locator('.tabbar .tab-row.projects .tab.active').count()) === 1)),
    "and its project's tab back to the last row, with no session to head a row of",
  )
  await backToBoard()
  // Claude Code saved the answer: the next tackle goes straight ahead.
  writeFileSync(claudeJson, JSON.stringify({ projects: { [root.replace(/\\/g, '/')]: { hasTrustDialogAccepted: true } } }))
  await page.locator('.card-modal').getByRole('button', { name: 'Tackle', exact: true }).click()
  await page.locator('.session-row').first().waitFor()
  check((await trustDialog.count()) === 0, 'once the folder is trusted, nothing is asked')
  // Its agent keeps a transcript: the session opens on its Conversation, the terminal behind it.
  const sessionViews = page.locator('.session-head').getByRole('tablist', { name: 'Session view' })
  check(
    !!(await until(async () => (await page.locator('.session-view .conversation').isVisible()) && (await page.locator('.session-view .terminal-body').isHidden()))) &&
      (await sessionViews.getByRole('tab', { selected: true }).textContent()) === 'Conversation',
    'a session of an agent that keeps a transcript opens on its Conversation',
  )
  check((await page.locator('.xterm-host').count()) >= 1, 'its terminal stays mounted behind it')
  await sessionViews.getByRole('tab', { name: 'Terminal' }).click()
  const termText = await until(async () => {
    const t = await page.locator('.xterm-host:visible .xterm-rows').textContent()
    return t?.includes('FAKE CLAUDE') ? t : ''
  }, 15000)
  check(!!termText, 'tackle opened a terminal running claude')
  // The tackle's session comes to the front, its own tab lit.
  const frontTitle = (await page.locator('.session-row').first().locator('.term-title').textContent()) ?? ''
  check(
    !!(await until(async () => (await page.locator('.session-view').isVisible()) && (await page.locator('.board-pane').count()) === 0)) &&
      (await sessionInFront(page)),
    'the tackle brings its session to the front, in place of the board',
  )
  check(
    (await page.locator('.session-row').first().getAttribute('class')).includes('active') &&
      (await page.locator('.agent-tab.active .tab-title').textContent()) === frontTitle &&
      (await page.locator('.agent-tab.active').getAttribute('data-session')) === (await page.locator('.session-row').first().getAttribute('data-session')),
    `its row is lit, and its tab is in front, named after it (${await page.locator('.agent-tab.active').textContent()})`,
  )
  // The project has a session now: a row of its own in the tab bar, its board's tab first.
  const tackleBar = tabRow(mainProject)
  check(
    (await page.locator('.tabbar .tab-row').count()) === 1 &&
      (await tackleBar.locator('.tab, .agent-tab').evaluateAll(els => els.map(el => el.className.split(' ')[0])).then(kinds => kinds.join(' '))) === 'tab agent-tab',
    "the project gets a row of its own in the tab bar: its board's tab first, then its session's",
  )
  check(
    (await tackleBar.locator('.tab').getAttribute('title')) === mainKey() && (await page.locator('.tab.active').count()) === 0,
    "the board's tab stays in sight beside the session's, and only the session's is lit",
  )
  const sessionBox = await page.locator('.session-view').boundingBox()
  const workspaceBox = await page.locator('.workspace').boundingBox()
  check(Math.abs(sessionBox.height - workspaceBox.height) <= 1, 'the session takes the whole height of the main area')
  await checkChangesView(tackleId)
  await checkFilesView(tackleBar)
  await tackleBar.locator('.tab').click()
  check(
    !!(await until(async () => (await page.locator('.card-modal').count()) === 1 && (await page.locator('.session-view').isHidden()))) &&
      (await tackleBar.locator('.tab.active').count()) === 1 &&
      (await page.locator('.agent-tab.active').count()) === 0,
    "the row's first button goes back to the project's board, the card still open, and it is the one lit",
  )
  check((await page.locator('.xterm-host').count()) >= 1, 'and the session keeps its terminal behind it')
  await page.locator('.session-row').first().click()
  check(!!(await until(() => page.locator('.session-view').isVisible())), 'a click on its row in the side panel brings it back')
  check(((await page.locator('.xterm-host:visible .xterm-rows').textContent()) ?? '').includes('FAKE CLAUDE'), 'with what it printed, on the view it was left on')
  await toBoards()
  await page.locator('.card-modal').waitFor()
  const firstKind = page.locator('.session-row').first().locator('.term-kind')
  check((await firstKind.getAttribute('class'))?.includes('local') && (await firstKind.textContent()) === '▣', 'a terminal tackle\'s tab shows the terminal glyph')
  // ---- the session's row: its agent's mark and its menu; the project's arrow folds its sessions ----
  const tackleRow = page.locator('.session-row').first()
  check(
    (await tackleRow.locator('.agent-mark').textContent()) === '✳' && (await tackleRow.locator('.agent-mark').getAttribute('aria-label')) === 'Claude Code',
    "the session's row carries its agent's mark",
  )
  await tackleRow.click({ button: 'right' })
  const rowMenu = await page.locator('.ctx-menu .ctx-label').allTextContents()
  check(
    ['Open in its own window', 'Open its card', 'Copy session id', 'End the session'].every(l => rowMenu.includes(l)),
    `its menu opens it in its own window or its card, copies its id, ends it (${rowMenu.join(' / ')})`,
  )
  await itemNamed('Copy session id').click()
  check(/^[0-9a-f-]{36}$/.test(await app.evaluate(({ clipboard }) => clipboard.readText())), 'Copy session id puts its id on the clipboard')
  const mainSessions = () => page.locator(`.project[data-project="${mainProject}"] .session-row`).count()
  const turned = () => projectTwisty.locator('svg').evaluate(el => getComputedStyle(el).transform)
  check(
    (await projectTwisty.locator('svg').count()) === 1 && (await projectTwisty.isVisible()),
    'the project has its arrow, a drawn chevron, once it has a session',
  )
  const openTurn = await turned()
  await projectTwisty.click()
  check(!!(await until(async () => (await mainSessions()) === 0)), "the project's arrow folds its sessions")
  check(!!(await until(async () => (await turned()) !== openTurn)), 'and the chevron turns')
  await projectTwisty.click()
  check(!!(await until(async () => (await mainSessions()) > 0)), 'a second click unfolds them')
  check(!(await page.locator('.session-row').first().locator('.term-title').textContent())?.startsWith('☁'), 'its title is the session name alone')
  check(termText.includes('prompt=given'), 'claude received the prompt (no option swallowed it)')
  const calls = sessionCalls()
  const args = calls[0].split('\0')
  check(args.includes('--session-id') && args.includes('--add-dir') && args.includes('-n'), `claude args: ${args.slice(0, 7).join(' ')}`)
  check(args[args.indexOf('--add-dir') + 1] === path.join(root, MAIN.path), `handed its board's folder, not the whole board repo (${args[args.indexOf('--add-dir') + 1]})`)
  check(args.at(-2)?.includes(`Tackle card ${tackleId}`) ?? false, `the prompt names ${tackleId}`)
  const tackled = readFileSync(path.join(root, MAIN.path, 'cards', `${tackleId}.md`), 'utf8')
  check(tackled.includes('sessions:') && tackled.includes('kind: local'), 'the session is recorded on the card')

  // ---- the companion mod: the folder on the argv, and the cards in the environment ----
  const pluginArg = args.indexOf('--plugin-dir')
  check(pluginArg > 0 && args[pluginArg + 1] === standInMod, `the session got the mod's folder (${args[pluginArg + 1]})`)
  check(pluginArg < args.indexOf('-n'), 'before the options that take one value, as --mcp-config is')
  const tackleEnv = sessionEnvs()[0] ?? {}
  check(tackleEnv.CORKBOARD_CARDS === tackleId, `and an environment naming its cards (${tackleEnv.CORKBOARD_CARDS})`)
  check(tackleEnv.CORKBOARD_BOARD?.endsWith(`:${MAIN.path}`) ?? false, `the board they are on (${tackleEnv.CORKBOARD_BOARD})`)
  check(tackleEnv.CORKBOARD_BOARD_DIR === path.join(root, MAIN.path), `the board's folder (${tackleEnv.CORKBOARD_BOARD_DIR})`)
  check(tackleEnv.CORKBOARD_CARD_PREFIX === MAIN.key, `its card prefix (${tackleEnv.CORKBOARD_CARD_PREFIX})`)
  check(tackleEnv.CORKBOARD_WORK === '0', 'and no work mode in a personal project')
  check(tackleEnv.CLAUDE_CODE_ENABLE_FUNCTION_HOOKS === '1', 'with the plugin API the mod needs turned on')

  // ---- the MCP server: the session got its config, and its tools change the card ----
  const mcpArg = args.indexOf('--mcp-config')
  const mcpFile = mcpArg > 0 ? args[mcpArg + 1] : ''
  check(!!mcpFile && existsSync(mcpFile), `the session got the MCP server's config (${mcpFile})`)
  const server = mcpFile ? JSON.parse(readFileSync(mcpFile, 'utf8')).mcpServers?.corkboard : undefined
  const mcpUrl = server?.url
  const mcpToken = server?.headers?.Authorization?.replace(/^Bearer /, '')
  check(mcpUrl === `http://127.0.0.1:${mcpPort}/mcp` && server?.type === 'http', `on CORKBOARD_MCP_PORT, over HTTP (${mcpUrl})`)
  check(mcpToken === readFileSync(path.join(scratch, 'profile', 'mcp-token'), 'utf8').trim(), 'with the token the app keeps in its user data')
  check(!args.some(a => a.includes(mcpToken)), 'and the token is in no argument')
  check(args.at(-2)?.includes('corkboard tools') ?? false, 'the prompt says to change the card with the tools')
  check((await mcpCall(mcpUrl, undefined, 'tools/list')).status === 401, 'the server turns away a request without the token')
  check((await mcpCall(mcpUrl, 'wrong', 'tools/list')).status === 401, 'and one with the wrong token')
  const listed = await mcpTool(mcpUrl, mcpToken, 'list_boards', {})
  const mcpBoard = listed.flatMap(p => p.boards).find(b => b.cardPrefix === MAIN.key)
  check(!!mcpBoard && mcpBoard.flow?.done === 'done', `list_boards names ${MAIN.title} with its flow (${mcpBoard?.board})`)
  check(mcpBoard?.board === tackleEnv.CORKBOARD_BOARD, 'under the key the session got in CORKBOARD_BOARD')
  const mcpBoardKey = mcpBoard?.board
  // The card starts in done (the fixture), and a move to the list a card is already in changes
  // nothing, its stamp included: take it out of done first, so the move back is a move.
  const parked = await mcpTool(mcpUrl, mcpToken, 'move_card', { id: tackleId, list: 'next' })
  check(parked.list === 'next', `move_card takes ${tackleId} out of done, by list id (${parked.list})`)
  const mcpBefore = Date.now()
  const doneByTool = await mcpTool(mcpUrl, mcpToken, 'move_card', { id: tackleId, flow: 'done' })
  check(doneByTool.list === 'done' && Date.parse(doneByTool.updated) >= mcpBefore - 1000, `move_card moved ${tackleId} to done, stamped by the app (${doneByTool.updated})`)
  check(await until(() => /^list: done$/m.test(readFileSync(path.join(root, MAIN.path, 'cards', `${tackleId}.md`), 'utf8'))), 'the card file has it')
  check(!!(await until(async () => (await page.locator(`.column[data-list="done"] .card[data-card="${tackleId}"]`).count()) === 1)), 'and the board on screen shows it')
  const noList = await mcpTool(mcpUrl, mcpToken, 'move_card', { id: tackleId, list: 'no-such-list' })
  check(noList.error?.includes('has no list no-such-list') ?? false, `a list that is not there is refused (${noList.error})`)

  const cardFileOf = id => path.join(root, MAIN.path, 'cards', `${id}.md`)

  // ---- the session's status, as the mod reports it: the tab follows the reports ----
  // The sequence keeps every desktop notification out (a later check counts them): none of these
  // changes ends a turn that was working.
  const sessionId = args[args.indexOf('--session-id') + 1]
  check(tackleEnv.CORKBOARD_SESSION === sessionId, `the environment names the session id the tab knows (${tackleEnv.CORKBOARD_SESSION})`)
  const tackleIcon = () => page.locator('.session-row').first().locator('.term-status').getAttribute('class')
  const asked = await mcpTool(mcpUrl, mcpToken, 'report_status', { session: sessionId, status: 'permission' })
  check(asked.status === 'permission', `report_status takes a report for the session (${JSON.stringify(asked)})`)
  check(!!(await until(async () => (await tackleIcon()).includes('permission'))), 'a session waiting for a permission gets its own badge on its tab')
  await mcpTool(mcpUrl, mcpToken, 'report_status', { session: sessionId, status: 'ended' })
  await mcpTool(mcpUrl, mcpToken, 'report_status', { session: sessionId, status: 'waiting' })
  await mcpTool(mcpUrl, mcpToken, 'report_status', { session: sessionId, status: 'error' })
  check(!!(await until(async () => (await tackleIcon()).includes('error'))), 'and one stopped on an error another')
  await mcpTool(mcpUrl, mcpToken, 'report_status', { session: sessionId, status: 'ended' })
  check(!!(await until(async () => (await tackleIcon()).includes('shell'))), 'a session that ends hands the tab back to the titles')
  const stranger = await mcpTool(mcpUrl, mcpToken, 'report_status', { session: 'no-such-session', status: 'working' })
  check(stranger.error?.includes('no-such-session') ?? false, `a session no tab runs is refused (${stranger.error})`)

  // ---- the session's conversation, read from the transcript the stand-in wrote ----
  // No view shows it yet: the window asks through the bridge, as the Conversation view will.
  const transcriptOf = () => {
    for (const folder of existsSync(transcriptsDir) ? readdirSync(transcriptsDir) : []) {
      const file = path.join(transcriptsDir, folder, `${sessionId}.jsonl`)
      if (existsSync(file)) return file
    }
  }
  check(!!(await until(() => transcriptOf())), 'the stand-in wrote the session a transcript')
  const watched = await page.evaluate(async id => {
    window.__transcript = []
    window.__transcriptOff = window.corkboard.on.transcript(update => update.sessionId === id && window.__transcript.push(update))
    return window.corkboard.transcript.watch(id)
  }, sessionId)
  const shapes = events => events.map(e => `${e.t}${e.t === 'tool' ? `:${e.title}:${e.pending ? 'pending' : e.ok}` : ''}`).join(' ')
  check(shapes(watched?.events ?? []) === 'prompt text tool:npm test:pending' && watched.earlier === 0, `the window gets the conversation so far (${shapes(watched?.events ?? [])})`)
  check(watched?.events[0].full?.includes(tackleId) ?? false, 'its first event is the tackle prompt')
  appendFileSync(
    transcriptOf(),
    JSON.stringify({ type: 'user', uuid: `${sessionId}-4`, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${sessionId}`, content: 'Tests  3 passed (3)' }] }, toolUseResult: { stdout: 'Tests  3 passed (3)', stderr: '' } }) + '\n' +
      JSON.stringify({ type: 'assistant', uuid: `${sessionId}-5`, message: { role: 'assistant', content: [{ type: 'text', text: 'The tests pass.' }] } }) + '\n',
  )
  const transcriptHeard = () => page.evaluate(() => window.__transcript.flatMap(u => u.events))
  check(!!(await until(async () => (await transcriptHeard()).length >= 2)), 'what the session writes next reaches the window')
  const next = await transcriptHeard()
  check(shapes(next) === 'tool:npm test:true text', `only what is new: the command's result, under its id, and the text after it (${shapes(next)})`)
  check(next[0]?.id === watched?.events[2]?.id && next[0]?.meta === 'Tests  3 passed (3)', `the result replaces the call it answers (${next[0]?.meta})`)
  check((await page.evaluate(id => window.corkboard.transcript.watch(id, 'agy'), sessionId)) === null, 'an agent that keeps no transcript has no conversation')
  await page.evaluate(id => {
    window.__transcriptOff()
    return window.corkboard.transcript.unwatch(id)
  }, sessionId)
  await checkConversationView(tackleId, sessionId, transcriptOf(), { mcpUrl, mcpToken })
  await checkConversationCards(tackleId, sessionId, transcriptOf(), { mcpUrl, mcpToken, boardKey: mcpBoardKey })

  // ---- a session takes a card, then lets go of it: the card file and the tab follow ----
  // The board's flow has no doing list, so the adopted card stays where it is.
  const tackleTitle = () => page.locator('.session-row').first().locator('.term-title').textContent()
  const titleBefore = await tackleTitle()
  const joined = (await mcpTool(mcpUrl, mcpToken, 'search_cards', { board: mcpBoardKey, list: 'done' })).cards.find(c => c.id !== tackleId)?.id
  const adopted = await mcpTool(mcpUrl, mcpToken, 'adopt_card', { session: sessionId, id: joined })
  check(adopted.cards?.join() === `${tackleId},${joined}`, `adopt_card takes ${joined} into the session (${JSON.stringify(adopted)})`)
  check(readFileSync(cardFileOf(joined), 'utf8').includes(`id: ${sessionId}`), 'its card file records the session')
  check(!!(await until(async () => (await tackleTitle()) === `${tackleId} +1`)), `and the tab is titled after both, folded (${await tackleTitle()})`)
  check((await mcpTool(mcpUrl, mcpToken, 'session_cards', { session: sessionId })).cards?.length === 2, 'session_cards names both')
  const released = await mcpTool(mcpUrl, mcpToken, 'release_card', { session: sessionId, id: joined })
  check(released.cards?.join() === tackleId, `release_card lets go of it (${JSON.stringify(released)})`)
  check(await until(() => !readFileSync(cardFileOf(joined), 'utf8').includes('sessions:')), 'its card file no longer records the session')
  check(!!(await until(async () => (await tackleTitle()) === titleBefore)), `and the tab has its own title back (${await tackleTitle()})`)
  const unknown = await mcpTool(mcpUrl, mcpToken, 'adopt_card', { session: 'no-such-session', id: joined })
  check(unknown.error?.includes('knows no session') ?? false, `adopt_card refuses a session it does not know (${unknown.error})`)

  // Forget it again from the card modal.
  await page.locator('.card-modal .sessions li').first().waitFor()
  await page.locator('.card-modal').getByRole('button', { name: 'Forget this session' }).first().click()
  const forgotten = await until(() => !readFileSync(path.join(root, MAIN.path, 'cards', `${tackleId}.md`), 'utf8').includes('sessions:'))
  check(forgotten, 'forgetting the session takes it off the card')
  check((await page.locator('.card-modal .sessions li').count()) === 0, 'and off the card modal')

  // ---- no Claude desktop: the tackle menu, the session's header and its card offer none ----
  await page.locator('.card-modal').getByRole('button', { name: 'Tackle in…' }).click()
  const tacklePlaces = await page.locator('.ctx-menu').last().getByRole('menuitem').allTextContents()
  check(tacklePlaces.length > 0 && !tacklePlaces.some(t => t.includes('desktop')), `the tackle menu offers no Claude desktop (${tacklePlaces.join(' / ')})`)
  await page.keyboard.press('Escape')
  const callsBeforeTerminal = sessionCalls().length
  await page.locator('.card-modal').getByRole('button', { name: 'Tackle', exact: true }).click()
  await until(() => readFileSync(cardFileOf(tackleId), 'utf8').includes('kind: local'))
  await until(() => sessionCalls().length > callsBeforeTerminal, 15000)
  await page.locator('.session-head').waitFor()
  check((await page.locator('.session-head').getByRole('button', { name: 'Claude desktop' }).count()) === 0, "the session's header has no Claude desktop button")
  await backToBoard()
  await page.locator('.card-modal .sessions li', { hasText: 'Terminal' }).first().waitFor()
  check((await page.locator('.card-modal .sessions').getByRole('button', { name: 'Desktop' }).count()) === 0, "and its row on the card has no Desktop button")
  check(!openedUrls().some(u => u.startsWith('claude://')), 'no claude:// link was ever opened')

  // ---- Discuss: a card from its menu, a list from its menu, a board from its own ----
  const todoCard = page.locator('.column[data-list="todo"] .card').first()
  const talkId = await todoCard.getAttribute('data-card')
  const callsBeforeTalk = sessionCalls().length
  const drawerTalkTip = await page.locator('.card-modal').getByRole('button', { name: 'Discuss', exact: true }).getAttribute('title')
  check(!!drawerTalkTip?.includes('in a terminal'), "the card's Discuss opens in a terminal")
  await closeCard()
  await todoCard.click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: /^Discuss/ }).hover()
  const talkPlaces = await page.locator('.ctx-menu').last().getByRole('menuitem').allTextContents()
  check(talkPlaces.join(' / ') === 'In a terminal', `the card menu's Discuss offers a terminal alone (${talkPlaces.join(' / ')})`)
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'In a terminal' }).click()
  const talk = await until(() => sessionCalls().slice(callsBeforeTalk)[0], 15000)
  const talkPrompt = talk?.split('\0').at(-2) ?? ''
  check(talkPrompt.startsWith(`Let's discuss card ${talkId}`), `Discuss opens a session about ${talkId}`)
  check(talkPrompt.includes('Do not implement anything') && !talkPrompt.includes(`Card: ${talkId}`), 'its prompt forbids implementing and asks for no commits')
  await backToBoard()
  const talkFile = readFileSync(cardFileOf(talkId), 'utf8')
  check(talkFile.includes('purpose: discuss') && talkFile.includes('list: todo'), 'the discussion is recorded and the card stays in its list')
  check((await page.locator(`.card[data-card="${talkId}"] .badge.discuss`).count()) === 1, 'the card shows a discussion badge')

  const callsBeforeTriage = sessionCalls().length
  await page.locator('.column[data-list="todo"] .column-head').click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: /Discuss \/ triage/ }).hover()
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'In a terminal' }).click()
  const triage = await until(() => sessionCalls().slice(callsBeforeTriage)[0], 15000)
  check((triage?.split('\0').at(-2) ?? '').startsWith("Let's triage"), 'Discuss / triage on a list opens one session for the whole list')
  check(sessionCalls().length === callsBeforeTriage + 1, 'one session, not one per card')
  await backToBoard()

  // The board in front is the main one: its menu is the project's *Main board*.
  const boardTitle = MAIN.title
  const callsBeforeBoardTalk = sessionCalls().length
  await page.locator('.project-row').first().click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: /Main board/ }).hover()
  await page.locator('.ctx-menu').getByRole('menuitem', { name: /Discuss \/ triage/ }).hover()
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'In a terminal' }).click()
  const boardTalk = await until(() => sessionCalls().slice(callsBeforeBoardTalk)[0], 15000)
  const boardPrompt = boardTalk?.split('\0').at(-2) ?? ''
  check(boardPrompt.startsWith(`Let's triage the whole "${boardTitle}" board`), `Discuss / triage on a board opens one session for all of ${boardTitle}`)
  check(boardPrompt.includes(`${talkId}: `) && boardPrompt.includes('   List: '), 'its prompt lists every card with its list')
  check(!!(await until(() => sessionInFront(page))), 'the discussion comes to the front too')
  await shot('05-terminal')
  await showMain()

  // ---- a second agent: Antigravity, once this machine has it ----
  installOtherAgent('agy')
  const gear = page.locator('.sidebar-head').getByRole('button', { name: "Corkboard settings: this machine's, for every project" })
  /** An agent's row on the settings' Agents page, and the version line under its name. */
  const agentRow = id => page.getByRole('dialog').locator(`.agent-row[data-agent="${id}"]`)
  const agentVersion = async id => (await agentRow(id).locator('.agent-version').textContent().catch(() => '')) ?? ''
  const openAgents = async () => {
    await gear.click()
    await settingsSection('agents')
  }
  const discussMenu = async () => {
    await todoCard.click({ button: 'right' })
    await page.locator('.ctx-menu').getByRole('menuitem', { name: /^Discuss/ }).hover()
    return page.locator('.ctx-menu').last()
  }
  // The settings look for the agents again as they open: agy is found, with its version.
  await openAgents()
  check(!!(await until(async () => (await agentVersion('agy')) === 'agy 1.5.28')), `the settings find agy once it is installed, with its version (${await agentVersion('agy')})`)
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  const agentMenu = await discussMenu()
  const agentItems = await agentMenu.getByRole('menuitem').allTextContents()
  check(
    (await agentMenu.locator('.ctx-heading').textContent()) === 'Claude Code · default' && agentItems.some(t => t.startsWith('With Antigravity')) && agentItems.some(t => t.startsWith('Agents…')),
    `with a second agent, the menu names the default first, then offers the other and the settings (${agentItems.join(' / ')})`,
  )
  check(agentItems[0].startsWith('In a terminal'), "the default agent's places keep their place at the top")
  // The menu's Agents… opens the settings on their page.
  await agentMenu.getByRole('menuitem', { name: /^Agents…/ }).click()
  check(!!(await until(async () => (await settingsHeading()) === 'Agents')), `the menu's Agents… opens the settings on Agents (${await settingsHeading()})`)
  await until(async () => (await agentVersion('agy')) === 'agy 1.5.28')
  const offCaps = id => agentRow(id).locator('.cap.off').allTextContents()
  check((await offCaps('claude')).length === 0, `Claude Code lacks no capability (${await offCaps('claude')})`)
  check(
    (await offCaps('agy')).includes('No cloud sessions') && (await offCaps('agy')).includes('No board tools'),
    `agy's missing ones are struck through, read from its definition (${(await offCaps('agy')).join(', ')})`,
  )
  check((await agentRow('agy').locator('[data-cap="instructions"]').textContent()) === 'Reads AGENTS.md', 'and it names the instructions file agy reads')
  check(
    (await agentRow('claude').getByRole('button', { name: 'Update' }).count()) === 1 && (await agentRow('agy').getByRole('button', { name: 'Update' }).count()) === 0,
    'Update is offered for Claude Code, which has a command for it, not for agy',
  )
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await (await discussMenu()).getByRole('menuitem', { name: /^With Antigravity/ }).hover()
  const agyPlaces = await page.locator('.ctx-menu').last().getByRole('menuitem').allTextContents()
  check(agyPlaces.join(' / ') === 'In a terminal', `Antigravity discusses in a terminal (${agyPlaces.join(' / ')})`)
  await page.locator('.ctx-menu').last().getByRole('menuitem', { name: 'In a terminal' }).click()
  const agyTalk = await until(() => agentCalls('agy')[0], 15000)
  // agy makes the first of its folders by path its primary one and its working directory: the
  // board's folder sorts before the code repo here, so it isn't handed over, and agy stays put.
  check(path.join(root, MAIN.path) < codeRepo, `the board's folder sorts before the code repo (${path.join(root, MAIN.path)} < ${codeRepo})`)
  check(!!agyTalk && agyTalk.length === 2 && agyTalk[0] === '-i', `agy starts with its prompt after -i, and no folder that would take the code repo's place (${agyTalk?.slice(0, 1).join(' ')})`)
  const agyPrompt = agyTalk?.at(-1) ?? ''
  check(agyPrompt.startsWith(`Let's discuss card ${talkId}`) && !agyPrompt.includes('corkboard tools'), 'its prompt is the discussion, with the file rules: agy gets no MCP server')
  check(!agyTalk?.some(a => ['--mcp-config', '--plugin-dir', '-n', '--session-id'].includes(a)), "and none of Claude Code's options")
  check(!!(await until(() => /agent: agy/.test(readFileSync(cardFileOf(talkId), 'utf8')))), 'the card records the session as an Antigravity one')
  // The session's entry on the card (`sessions:`, one `- ` item each), once it has an id.
  const sessionIdOf = (id, agent) =>
    readFileSync(cardFileOf(id), 'utf8')
      .split(/\n {2}- /)
      .filter(block => block.includes(`agent: ${agent}`))
      .map(block => /(?:^|\n\s*)id: ([0-9a-f-]{36})/.exec(block)?.[1])
      .find(Boolean)
  /** Ends the tab that runs a session, by the id it knows: false when no tab knows it. */
  const endTabOf = sessionId =>
    page.evaluate(async id => {
      const tab = (await window.corkboard.pty.list()).find(t => t.sessionId === id)
      if (tab) window.corkboard.pty.kill(tab.id)
      return !!tab
    }, sessionId)
  const agyId = await until(() => sessionIdOf(talkId, 'agy'), 8000)
  check(!!agyId && existsSync(path.join(agyHome, 'conversations', `${agyId}.db`)), `and gets the id of the conversation agy wrote as it started (${agyId})`)
  await backToBoard()
  await page.locator(`.card[data-card="${talkId}"]`).click()
  const agyRow = page.locator('.card-modal .session', { has: page.locator('.k-agent', { hasText: 'Antigravity' }) })
  check(!!(await until(async () => (await agyRow.count()) === 1)), "the card's session row names its agent")
  // The tab learns the id too: its row offers Show while it runs, and Resume once it has ended.
  check(!!(await until(async () => (await agyRow.getByRole('button', { name: 'Show' }).count()) === 1)), 'its tab knows the session it runs, found once it started')
  check(await endTabOf(agyId), 'by the same id')
  await agyRow.getByRole('button', { name: 'Resume' }).click()
  const agyResume = await until(() => agentCalls('agy')[1], 15000)
  check(agyResume?.join(' ') === `--conversation ${agyId}`, `Resume opens the conversation again in agy, with no folder either (${agyResume?.join(' ')})`)
  await backToBoard()
  // Antigravity as the app's default: the card's Tackle starts it, and loses Claude Code's places.
  await openAgents()
  await page.getByRole('dialog').getByRole('radio', { name: 'Antigravity as the default agent' }).check()
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await until(async () => (await appDialogs().count()) === 0)
  const tackleButton = page.locator('.card-modal').getByRole('button', { name: 'Tackle', exact: true })
  check(!!(await until(async () => (await tackleButton.getAttribute('title').catch(() => '')) === 'Tackle with Antigravity, in a terminal')), "the card's Tackle names the default agent")
  await page.locator('.card-modal').getByRole('button', { name: 'Tackle in…' }).click()
  const agyTacklePlaces = await page.locator('.ctx-menu .ctx-label').allTextContents()
  check(agyTacklePlaces[0] === 'In a terminal' && !agyTacklePlaces.includes('In Claude Cloud'), `and its menu offers no Cloud for an agent without one (${agyTacklePlaces.join(' / ')})`)
  await page.keyboard.press('Escape')
  const drawerTalk = await page.locator('.card-modal').getByRole('button', { name: 'Discuss', exact: true }).getAttribute('title')
  check(!!drawerTalk?.includes('in a terminal'), 'its Discuss opens in a terminal')
  await openAgents()
  check(await page.getByRole('dialog').getByRole('radio', { name: 'Antigravity as the default agent' }).isChecked(), 'the Agents page shows Antigravity as the default')
  await page.getByRole('dialog').getByRole('radio', { name: 'Claude Code as the default agent' }).check()
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await until(async () => (await appDialogs().count()) === 0)
  removeOtherAgent('agy')

  // ---- Codex: the MCP server through -c overrides, its id read off its rollout ----
  installOtherAgent('codex')
  await openAgents()
  check(!!(await until(async () => (await agentVersion('agy')).includes("isn't found"))), `once agy is gone, the settings say it isn't found (${await agentVersion('agy')})`)
  check(await page.getByRole('dialog').getByRole('radio', { name: 'Antigravity as the default agent' }).isDisabled(), 'and it can no longer be made the default')
  check(!!(await until(async () => (await agentVersion('codex')) === 'codex 0.176.0')), `and find codex, with its version (${await agentVersion('codex')})`)
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await closeCard()
  await todoCard.click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: /^Discuss/ }).hover()
  await page.locator('.ctx-menu').last().getByRole('menuitem', { name: /^With Codex/ }).hover()
  await page.locator('.ctx-menu').last().getByRole('menuitem', { name: 'In a terminal' }).click()
  const codexTalk = await until(() => agentCalls('codex')[0], 15000)
  const codexPrompt = codexTalk?.at(-1) ?? ''
  check(
    !!codexTalk && codexTalk.slice(0, 4).join(' ') === `--sandbox workspace-write --add-dir ${path.join(root, MAIN.path)}` && codexPrompt.startsWith(`Let's discuss card ${talkId}`),
    `codex starts with the board's folder, writable in a folder it doesn't trust yet, and the prompt last (${codexTalk?.slice(0, 4).join(' ')})`,
  )
  const codexUrl = codexTalk?.find(a => a.startsWith('mcp_servers.corkboard.url='))
  check(codexUrl === `mcp_servers.corkboard.url="http://127.0.0.1:${mcpPort}/mcp"` && codexTalk.includes('mcp_servers.corkboard.bearer_token_env_var="CORKBOARD_MCP_TOKEN"'), `it gets the MCP server as -c overrides of one session's config (${codexUrl})`)
  const appToken = readFileSync(path.join(scratch, 'profile', 'mcp-token'), 'utf8').trim()
  const codexToken = readFileSync(agentLog.replace('calls', 'tokens'), 'utf8').trim().split('\n')[0]
  check(codexToken === appToken && !codexTalk.some(a => a.includes(appToken)), 'the token in its environment, never its argv')
  check(codexPrompt.includes('change the card with the corkboard tools'), 'so its prompt says to use the tools')
  const codexId = await until(() => sessionIdOf(talkId, 'codex'), 8000)
  check(!!codexId, `the card gets the id of the rollout codex wrote in its folder (${codexId})`)
  await backToBoard()
  await page.locator(`.card[data-card="${talkId}"]`).click()
  const codexRow = page.locator('.card-modal .session', { has: page.locator('.k-agent', { hasText: 'Codex' }) })
  check(!!(await until(async () => (await codexRow.count()) === 1)), 'its session row names Codex')
  // Its rollout is its conversation, read by the id the tab learned once Codex started.
  const codexTab = await until(async () => (await page.evaluate(() => window.corkboard.pty.list())).find(t => t.sessionId === codexId))
  check(codexTab?.agent === 'codex', `its tab knows the session it runs (${codexTab?.sessionId})`)
  const rolloutOf = id => {
    const walk = (dir, depth) =>
      (existsSync(dir) ? readdirSync(dir) : []).flatMap(n => (depth ? walk(path.join(dir, n), depth - 1) : n.endsWith(`-${id}.jsonl`) ? [path.join(dir, n)] : []))
    return walk(path.join(scratch, 'codex-home', 'sessions'), 3)[0]
  }
  const codexWatched = await page.evaluate(async id => {
    window.__codexTranscript = []
    window.__codexTranscriptOff = window.corkboard.on.transcript(update => update.sessionId === id && window.__codexTranscript.push(update))
    return window.corkboard.transcript.watch(id, 'codex')
  }, codexId)
  check(
    shapes(codexWatched?.events ?? []) === 'prompt tool:npm test:true text turn' && codexWatched.events[0].full?.startsWith(`Let's discuss card ${talkId}`),
    `the window gets a Codex session's conversation from its rollout (${shapes(codexWatched?.events ?? [])})`,
  )
  appendFileSync(
    rolloutOf(codexId),
    JSON.stringify({ timestamp: new Date().toISOString(), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', id: 'u2', content: [{ type: 'text', text: 'And the e2e?' }] } } }) + '\n',
  )
  const codexHeard = () => page.evaluate(() => window.__codexTranscript.flatMap(u => u.events))
  check(!!(await until(async () => (await codexHeard()).length >= 1)), 'and what Codex writes next')
  check(shapes(await codexHeard()) === 'user', `only that (${shapes(await codexHeard())})`)
  await page.evaluate(id => {
    window.__codexTranscriptOff()
    return window.corkboard.transcript.unwatch(id)
  }, codexId)
  check(await endTabOf(codexId), 'its tab ends')
  await codexRow.getByRole('button', { name: 'Resume' }).click()
  const codexResume = await until(() => agentCalls('codex')[1], 15000)
  check(codexResume?.[0] === 'resume' && codexResume.at(-1) === codexId && codexResume.some(a => a.startsWith('mcp_servers.corkboard.url=')), `Resume runs codex resume <id>, with the server again (${codexResume?.join(' ').slice(0, 80)})`)
  // Back to Claude Code alone, for the checks that follow.
  removeOtherAgent('codex')
  await openAgents()
  check(!!(await until(async () => (await agentVersion('codex')).includes("isn't found"))), 'once codex is gone, the settings say it is not found')
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()

  await backToBoard()
  // Tackle a whole list in parallel: one terminal per card, but one for the two cards in order.
  await closeCard()
  const before = await page.locator('.session-row').count()
  const callsBeforeParallel = sessionCalls().length
  const prime = page.locator('.column[data-list="todo"]')
  const primeIds = await prime.locator('.card').evaluateAll(cards => cards.map(c => c.getAttribute('data-card')))
  const ordered = primeIds.includes(ORDERED.first) && primeIds.includes(ORDERED.then)
  check(ordered, `To do holds the ordered pair ${ORDERED.first}, ${ORDERED.then} (${primeIds.join(' ')})`)
  const primeCount = primeIds.length - (ordered ? 1 : 0)
  await prime.locator('.column-head').click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Tackle all' }).hover()
  await page.getByRole('menuitem', { name: /In terminals, in parallel/ }).click()
  const parallelRows = await appDialogs().locator('.tackle-sessions li').allTextContents()
  const pairRow = parallelRows.find(r => r.includes(ORDERED.then)) ?? ''
  check(
    parallelRows.length === primeCount && pairRow.startsWith('Session') && pairRow.indexOf(ORDERED.first) >= 0 && pairRow.indexOf(ORDERED.first) < pairRow.indexOf(ORDERED.then),
    `the dialog says which cards share a session, in order (${pairRow})`,
  )
  await page.getByRole('button', { name: `Start ${primeCount} sessions` }).click()
  const after = await until(async () => ((await page.locator('.session-row').count()) === before + primeCount ? true : false), 15000)
  check(after, `parallel tackle opened ${primeCount} terminals`)
  await sleep(1500)
  const worktreeCalls = sessionCalls().slice(callsBeforeParallel)
  check(worktreeCalls.every(c => c.split('\0').includes('-w')), 'each parallel session runs in a worktree')
  const runCall = worktreeCalls.find(c => c.includes(`1. ${ORDERED.first}: `)) ?? ''
  check(
    runCall.includes(`2. ${ORDERED.then}: `) && runCall.includes('   Do it after 1.') && !worktreeCalls.some(c => c !== runCall && c.includes(`${ORDERED.then}: `)),
    `the ordered pair is one session, ${ORDERED.first} first`,
  )
  const runTree = runCall.split('\0')[runCall.split('\0').indexOf('-w') + 1]
  check(new Set(worktreeCalls.map(c => c.split('\0')[c.split('\0').indexOf('-w') + 1])).size === primeCount && runTree.startsWith(`cards-${ORDERED.first.toLowerCase()}-`), `every session has a worktree of its own, the pair's named after its first card (${runTree})`)
  const worktreeGlyphs = await page.locator('.session-row').evaluateAll((tabs, from) => tabs.slice(from).map(t => t.querySelector('.term-kind.local-worktree')?.textContent), before)
  check(worktreeGlyphs.length === primeCount && worktreeGlyphs.every(g => g === '⌥'), `a worktree tackle's tab shows the worktree glyph: ${worktreeGlyphs.join(' ')}`)
  const worktreeTip = await page.locator('.session-row').nth(before).getAttribute('title')
  check(!!worktreeTip?.includes('Worktree session') && worktreeTip.includes(`${path.sep}.claude${path.sep}worktrees${path.sep}`), 'its tooltip names the kind and the worktree\'s folder')

  // Cloud: asks first, then records the printed URL.
  await backToBoard()
  await page.locator('.column[data-list="tofix"] .card').first().click()
  const cloudId = (await page.locator('.card-modal .card-id').textContent()).trim()
  await tackleIn('In Claude Cloud')
  check((await appDialogs().count()) === 1, 'cloud tackle asks for confirmation')
  await page.getByRole('button', { name: 'Start cloud session' }).click()
  const cloudUrl = await until(() => readFileSync(path.join(root, MAIN.path, 'cards', `${cloudId}.md`), 'utf8').includes('claude.ai/code/session_fake123'), 15000)
  check(cloudUrl, 'the cloud session URL printed by claude is saved on the card')

  // Cloud, one session per card, from the list menu.
  await backToBoard()
  const callsBefore = sessionCalls().length
  await closeCard()
  await prime.locator('.column-head').click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Tackle all' }).hover()
  await page.getByRole('menuitem', { name: /Claude Cloud, one session per card/ }).click()
  await page.getByRole('button', { name: new RegExp(`Start ${primeCount} cloud sessions`) }).click()
  const cloudEach = await until(() => {
    const calls = sessionCalls().slice(callsBefore)
    return calls.length === primeCount && calls.every(c => c.startsWith('--cloud')) ? calls : null
  }, 15000)
  check(!!cloudEach, `cloud one-per-card started ${primeCount} cloud sessions`)
  await backToBoard()
  // ---- the order: a badge on the card that waits, its card's Related, an arrow on the map ----
  const waiter = prime.locator(`.card[data-card="${ORDERED.then}"]`)
  check((await waiter.locator('.badge.waits').textContent())?.includes('1'), `${ORDERED.then}'s face says it waits on one card`)
  check((await prime.locator(`.card[data-card="${ORDERED.first}"] .badge.waits`).count()) === 0, `${ORDERED.first} waits on nothing`)
  const orderedFile = path.join(root, MAIN.path, 'cards', `${ORDERED.then}.md`)
  await waiter.click()
  const afterSection = page.locator('.card-modal .related')
  check((await afterSection.locator('.rel.after').textContent()).includes(`waits on${ORDERED.first}`), `the card's Related says it waits on ${ORDERED.first}`)
  check((await page.locator('.card-modal .cm-waits').textContent()).includes(ORDERED.first), 'and so does its header, while that card is not done')
  await afterSection.getByRole('button', { name: `Not after ${ORDERED.first}` }).click()
  check(await until(() => !readFileSync(orderedFile, 'utf8').includes('after:')), 'taking it out writes the card without after')
  await afterSection.getByRole('button', { name: '+ Do after' }).click()
  await afterSection.locator('input[type="search"]').fill(ORDERED.first)
  await afterSection.locator('input[type="search"]').press('Enter')
  check(await until(() => readFileSync(orderedFile, 'utf8').includes(`after:\n  - ${ORDERED.first}\n`)), 'picking it writes it back')
  await page.locator('.card-modal').getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('tab', { name: 'Map', exact: true }).click()
  check(await until(async () => (await page.locator(`.react-flow__edge-order[data-id="after:${ORDERED.first}>${ORDERED.then}"]`).count()) === 1), 'the map draws the order as an arrow')
  await page.getByRole('tab', { name: 'Board', exact: true }).click()
  await prime.waitFor()

  // ---- card menu: copy the id, move the card to another board ----
  // Pinned by its id, so a card the cloud sessions still being recorded from the step above move
  // or touch between two clicks can't take its place.
  const moverId = await page.locator('.column[data-list="todo"] .card').first().getAttribute('data-card')
  const mover = page.locator(`.column[data-list="todo"] .card[data-card="${moverId}"]`)
  await mover.click({ button: 'right' })
  await shot('09-card-menu')
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Copy' }).hover()
  await page.getByRole('menuitem', { name: /Identifier/ }).click()
  const copied = await app.evaluate(({ clipboard }) => clipboard.readText())
  check(copied === moverId, `Copy › Identifier put ${copied} on the clipboard`)

  const promptCardFile = path.join(root, MAIN.path, 'cards', `${moverId}.md`)
  const moverBefore = readFileSync(promptCardFile, 'utf8')
  await mover.click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Copy' }).hover()
  await page.getByRole('menuitem', { name: /Tackle prompt/ }).click()
  const copiedPrompt = await until(async () => {
    const text = await app.evaluate(({ clipboard }) => clipboard.readText())
    return text.includes(`Card: ${moverId}`) ? text : null
  })
  check(!!copiedPrompt, `Copy › Tackle prompt put ${moverId}'s tackle prompt on the clipboard`)
  check(readFileSync(promptCardFile, 'utf8') === moverBefore, 'copying the prompt left the card as it was')
  check(!copiedPrompt?.includes('CLAUDE.md'), 'the prompt points to no CLAUDE.md the board repo lacks')

  // ---- the board repo has no CLAUDE.md: the side panel offers one ----
  const guideFile = path.join(root, 'CLAUDE.md')
  const offer = page.locator('.guide-offer')
  check((await offer.count()) === 1 && !existsSync(guideFile), 'a board repo without a CLAUDE.md gets an offer of one, and no file')
  await shot('09b-guide-offer')
  await offer.getByRole('button', { name: 'Add one' }).click()
  check(!!(await until(() => existsSync(guideFile))) && readFileSync(guideFile, 'utf8').includes('set its `updated:`'), 'Add one writes the CLAUDE.md with the card format')
  // Written after the CLAUDE.md.
  const agentsFile = path.join(root, 'AGENTS.md')
  check(!!(await until(() => existsSync(agentsFile) && readFileSync(agentsFile, 'utf8').includes('[CLAUDE.md](CLAUDE.md)'))), 'and an AGENTS.md that points other agents to it')
  check(!!(await until(async () => (await offer.count()) === 0)), 'and the offer goes away')
  const rootLogHas = text => execFileSync('git', ['log', '--format=%B'], { cwd: root, stdio: 'pipe' }).toString().includes(text)
  check(!!(await until(() => rootLogHas('Add CLAUDE.md'), 12000)), 'the app commits the CLAUDE.md it added')
  await mover.click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Copy' }).hover()
  await page.getByRole('menuitem', { name: /Tackle prompt/ }).click()
  check(!!(await until(async () => (await app.evaluate(({ clipboard }) => clipboard.readText())).includes('(its CLAUDE.md describes the card format)'))), 'now the prompt points to it')

  await page.locator(`.card[data-card="${moverId}"]`).click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Move to board' }).hover()
  await page.getByRole('menuitem', { name: `${MAIN.title} / ${IDEAS.title}` }).hover()
  await sleep(150)
  await shot('10-move-to-board')
  await page.getByRole('menuitem', { name: 'Considering' }).click()
  const movedFile = path.join(root, IDEAS.path, 'cards', `${moverId}.md`)
  const movedOver = await until(() => existsSync(movedFile) && !existsSync(path.join(root, MAIN.path, 'cards', `${moverId}.md`)))
  check(movedOver, `${moverId} moved to the Ideas board, keeping its id`)
  check(readFileSync(movedFile, 'utf8').includes('list: considering'), 'into the chosen list')

  // ---- grab scrolling ----
  const kanban = page.locator('.kanban')
  await kanban.evaluate(el => (el.scrollLeft = 0))
  const kb = await kanban.boundingBox()
  const emptyY = kb.y + 6 // the board's top padding, above the columns
  await page.mouse.move(kb.x + kb.width - 120, emptyY)
  await page.mouse.down()
  await page.mouse.move(kb.x + 200, emptyY, { steps: 12 })
  await page.mouse.up()
  const scrolled = await kanban.evaluate(el => el.scrollLeft)
  check(scrolled > 300, `dragging the board's background scrolls it (scrollLeft ${Math.round(scrolled)})`)

  // ---- sync: what the app committed reached the remote; the other machine's change comes in ----
  await page.locator('.sync-line, .foot-line').first().waitFor()
  const syncNow = async () => {
    await page.locator('.project-row').first().click({ button: 'right' })
    await page.locator('.ctx-menu').getByRole('menuitem', { name: /Sync now/ }).click()
  }
  await syncNow()
  const synced = await until(async () => (await page.locator('.project-row.sync-synced').count()) === 1, 15000)
  check(synced, 'the sync goes through')
  check(
    (await page.locator('.status-bar .sync-chip').count()) === 0 && (await page.locator('.project-row .sync-badge').count()) === 0,
    'and while all is well, neither the status bar nor the side panel says a word of it',
  )
  const remoteLog = execFileSync('git', ['log', '--format=%B', '-30', 'main'], { cwd: remote }).toString()
  check(remoteLog.includes('SB-1'), 'the board commits reached the remote')
  execFileSync('git', ['pull', '-q'], { cwd: otherMachine })
  const otherCard = path.join(otherMachine, MAIN.path, 'cards', `${TO_FIX}.md`)
  writeFileSync(otherCard, readFileSync(otherCard, 'utf8').replace(/^title: .*$/m, 'title: Renamed on the other machine').replace(/^updated: .*$/m, `updated: ${new Date().toISOString()}`))
  execFileSync('git', ['commit', '-qam', `Rename ${TO_FIX} elsewhere`], { cwd: otherMachine })
  // The app may push a commit of its own (the last drags, committed after their delay) between the
  // pull above and this push, as another machine would; the push then rebases and goes again.
  for (let attempt = 1; ; attempt++) {
    try {
      execFileSync('git', ['push', '-q'], { cwd: otherMachine, stdio: 'pipe' })
      break
    } catch (error) {
      if (attempt === 4) throw error
      execFileSync('git', ['pull', '-q', '--rebase'], { cwd: otherMachine })
    }
  }
  await syncNow()
  const pulled = await until(async () => (await page.locator(`.card[data-card="${TO_FIX}"]`, { hasText: 'Renamed on the other machine' }).count()) === 1, 15000)
  check(pulled, "the other machine's rename showed up after a sync")
  await shot('11-synced')

  // A push the remote refuses, slowly: the sync shows while it runs, then says it stopped and why,
  // with Look and Retry, in the status bar and as ⚠ on the project's row; once the remote takes
  // pushes again, Retry goes through and both go quiet.
  const refuseHook = path.join(remote, 'hooks', 'pre-receive')
  writeFileSync(refuseHook, '#!/bin/sh\nsleep 2\necho "no pushes today" >&2\nexit 1\n', { mode: 0o755 })
  execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'e2e: a commit to push'], { cwd: root, env: { ...process.env, ...gitIdentity } })
  await syncNow()
  const syncChip = page.locator('.status-bar .sync-chip')
  const rowBadge = page.locator(`.project[data-project="${mainProject}"] .project-row .sync-badge`)
  check((await syncChip.count()) === 0 && (await rowBadge.count()) === 0, 'a sync that only just started shows nothing yet')
  check(
    !!(await until(async () => (await syncChip.locator('.spinner').count()) === 1 && (await rowBadge.locator('.spinner').count()) === 1, 5000)),
    `while the sync runs, a spinner in the status bar and on the project's row (${await syncChip.textContent().catch(() => 'none')})`,
  )
  // Read while stopped, in one go in the page: an auto-commit of the app's may start another sync,
  // refused in turn, and read piece by piece the chip could say it stopped and then, a moment
  // later, that it is syncing again. Read at once, what is read is one state of the window.
  const stoppedNow = () =>
    page.evaluate(project => {
      const chip = document.querySelector('.status-bar .sync-chip')
      if (!chip?.classList.contains('stopped')) return null
      const badge = document.querySelector(`.project[data-project="${project}"] .project-row .sync-badge`)
      return {
        text: chip.querySelector('.sync-text')?.textContent ?? '',
        badge: badge?.textContent ?? '',
        label: badge?.getAttribute('aria-label') ?? '',
      }
    }, mainProject)
  const stopped = await until(stoppedNow, 15000)
  check(!!stopped, 'a refused push stops it, and the status bar says so')
  check(/refused/.test(stopped?.text) && /remote rejected/.test(stopped?.text), `saying what happened (${stopped?.text})`)
  check(stopped?.badge === '⚠' && stopped?.label === stopped?.text, "the project's row shows ⚠, saying the same")
  await page.locator('.toast').waitFor({ state: 'detached', timeout: 10000 }).catch(() => {})
  await syncChip.getByRole('button', { name: 'Look' }).click()
  const lookRow = page.locator('.session-row', { hasText: 'board repo' })
  check(!!(await until(async () => (await lookRow.count()) === 1 && (await page.locator('.session-view').isVisible()))), 'Look opens a shell in the board repo, in front')
  // A refused sync that the app starts again shows nothing in its first moments: wait it out.
  check(!!(await until(async () => (await page.locator('.status-bar .sync-chip.stopped').count()) === 1)), 'the status bar, under it, still says the sync stopped')
  await lookRow.first().click({ button: 'middle' })
  await until(async () => (await lookRow.count()) === 0)
  await backToBoard()
  rmSync(refuseHook)
  await syncChip.getByRole('button', { name: 'Retry' }).click()
  // A sync in its first moments shows nothing either: wait for it to have gone through.
  const syncedQuietly = () =>
    until(
      async () =>
        (await page.locator(`.project[data-project="${mainProject}"] .project-row.sync-synced`).count()) === 1 &&
        (await syncChip.count()) === 0 &&
        (await rowBadge.count()) === 0,
      15000,
    )
  check(!!(await syncedQuietly()), 'once the remote takes it, Retry goes through and both go quiet')
  const remoteSubjects = execFileSync('git', ['log', '--format=%s', '-10', 'main'], { cwd: remote }).toString().split('\n')
  check(remoteSubjects.includes('e2e: a commit to push'), 'the commit reached the remote')

  // A remote out of reach is nothing to act on from the app: a muted word, no ⚠, nothing to click.
  execFileSync('git', ['remote', 'set-url', 'origin', path.join(scratch, 'nowhere.git')], { cwd: root })
  await syncNow()
  check(
    !!(await until(async () => (await page.locator('.status-bar .sync-chip.offline').count()) === 1, 15000)),
    'an unreachable remote shows as offline at the end of the status bar',
  )
  check(
    (await syncChip.textContent()) === 'Board repo offline' && (await syncChip.getByRole('button').count()) === 0,
    `quietly, with no Look or Retry (${await syncChip.textContent()})`,
  )
  check((await rowBadge.textContent()) === 'offline', "and as a muted offline on the project's row, no ⚠")
  execFileSync('git', ['remote', 'set-url', 'origin', remote], { cwd: root })
  await syncNow()
  check(!!(await syncedQuietly()), 'back in reach, both go quiet again')

  // Both machines make a card under the same new id before either syncs: both cards survive, this
  // machine's under the next number, and the side panel says so until read.
  const mainCards = path.join(root, MAIN.path, 'cards')
  const clashNumber = Math.max(...cardFiles(mainCards).map(n => Number(/-(\d+)\.md$/.exec(n)?.[1] ?? 0))) + 1
  const clashId = `${MAIN.key}-${clashNumber}`
  const madeCard = (title, created) =>
    `---\nid: ${clashId}\ntitle: ${title}\nlist: todo\npos: 1\ncreated: ${created}\nupdated: ${created}\n---\n`
  // Written and committed here at once, as the app would, before it has a chance to push it.
  writeFileSync(path.join(mainCards, `${clashId}.md`), madeCard('Made on this machine', '2026-10-02T10:00:00.000Z'))
  execFileSync('git', ['add', '-A'], { cwd: root })
  execFileSync('git', ['commit', '-qm', `Add ${clashId}`], { cwd: root, env: { ...process.env, ...gitIdentity } })
  execFileSync('git', ['pull', '-q', '--rebase'], { cwd: otherMachine })
  writeFileSync(path.join(otherMachine, MAIN.path, 'cards', `${clashId}.md`), madeCard('Made on the other machine', '2026-10-02T11:00:00.000Z'))
  execFileSync('git', ['add', '-A'], { cwd: otherMachine })
  execFileSync('git', ['commit', '-qm', `Add ${clashId} elsewhere`], { cwd: otherMachine })
  execFileSync('git', ['push', '-q'], { cwd: otherMachine })
  await syncNow()
  const renumbered = `${MAIN.key}-${clashNumber + 1}`
  const notice = page.locator('.renumber-notice')
  check(!!(await until(async () => (await notice.count()) === 1, 15000)), 'a card made on both machines under one id: the side panel says one was renumbered')
  check(
    (await notice.textContent()).includes(`${clashId}, made here, is now ${renumbered}`),
    `naming the old id and the new (${(await notice.textContent()).trim()})`,
  )
  const bothCards = await until(
    async () =>
      (await page.locator(`.card[data-card="${clashId}"]`, { hasText: 'Made on the other machine' }).count()) === 1 &&
      (await page.locator(`.card[data-card="${renumbered}"]`, { hasText: 'Made on this machine' }).count()) === 1,
    10000,
  )
  const onBoard = async id => (await page.locator(`.card[data-card="${id}"]`).allTextContents()).join(' | ') || 'none'
  check(
    !!bothCards,
    `both cards are on the board: the other machine's under the id, this one's renumbered (${clashId}: ${await onBoard(clashId)}; ${renumbered}: ${await onBoard(renumbered)})`,
  )
  await shot('11-renumbered')
  // Untangle references: a terminal session with both cards in its prompt, the notice read.
  const callsBeforeUntangle = sessionCalls().length
  await notice.getByRole('button', { name: 'Untangle references' }).click()
  const untangle = await until(() => sessionCalls().slice(callsBeforeUntangle)[0], 15000)
  const untanglePrompt = untangle?.split('\0').at(-2) ?? ''
  const untangleArgs = untangle?.split('\0') ?? []
  check(untangleArgs[untangleArgs.indexOf('--add-dir') + 1] === root, 'handed the whole board repo, whose every board it searches')
  check(
    untanglePrompt.includes(`1. ${clashId} is now ${renumbered}`) && untanglePrompt.includes('Made on the other machine') && untanglePrompt.includes(`Card: ${clashId}`),
    'Untangle references starts a session naming the old id, the new one, both cards and the trailers to look for',
  )
  check(!!(await until(async () => (await notice.count()) === 0)), 'and takes the notice away')
  const untangled = readFileSync(path.join(mainCards, `${renumbered}.md`), 'utf8')
  check(untangled.includes('purpose: untangle') && untangled.includes('list: todo'), 'the untangle is recorded on the card, which stays in its list')
  await backToBoard()
  await page.locator(`.card[data-card="${renumbered}"]`).click({ button: 'right' })
  check((await page.locator('.ctx-menu').getByRole('menuitem', { name: /Untangle references/ }).count()) === 1, "the renumbered card's menu offers it too")
  await page.keyboard.press('Escape')
  await page.locator(`.card[data-card="${clashId}"]`).click({ button: 'right' })
  check((await page.locator('.ctx-menu').getByRole('menuitem', { name: /Untangle references/ }).count()) === 0, 'and no other card')
  await page.keyboard.press('Escape')

  // ---- the notification program: set in the app's settings, tried from there ----
  check((await page.locator('.sidebar-foot').getByRole('button', { name: /Corkboard settings/ }).count()) === 0, "the side panel's foot has no settings link: the gear is the one way in")
  await page.locator('.sidebar-head').getByRole('button', { name: "Corkboard settings: this machine's, for every project" }).click()
  const settings = page.getByRole('dialog')
  check((await settingsHeading()) === 'Agents' && (await settings.locator('.set-nav [data-section="agents"]').getAttribute('aria-current')) === 'page', "the gear in the side panel's header opens the settings on Corkboard's Agents")
  const navGroups = await settings.locator('.set-grp').allTextContents()
  check(navGroups.length === 3 && navGroups[0] === 'Corkboard' && navGroups[1].startsWith('Project · ') && navGroups[2].startsWith('Board · '), `its nav has the three scopes, the project and board in front named (${navGroups.join(' / ')})`)
  check((await settings.getByRole('combobox', { name: /Discuss opens in/ }).count()) === 0, 'and has no choice of where Discuss opens: a terminal, always')
  // Edits wait in each section while another is shown, and Save writes them all.
  await settingsSection('notifications')
  check(await settings.getByRole('checkbox', { name: 'Desktop notifications' }).isChecked(), 'desktop notifications are on to begin with')
  await settings.getByRole('button', { name: 'Browse…' }).click()
  check(!!(await until(async () => (await settings.getByLabel(/Notification program/).inputValue()) === fakeNotify)), 'Browse… fills in the notification program')
  await settings.getByRole('button', { name: 'Try it' }).click()
  check(!!(await until(async () => (await settings.locator('.notify-try.success').count()) === 1, 10000)), 'Try it runs it and says so')
  check(notifications().some(l => l.startsWith('test shell')), 'and the program got the test event')
  await shot('11-settings-notify')
  await settingsSection('agents')
  check(await settings.getByRole('radio', { name: 'Claude Code as the default agent' }).isChecked(), 'Claude Code is the default agent to begin with')
  const claudeVersion = await settings.locator('.agent-row[data-agent="claude"] .agent-version').textContent()
  check(claudeVersion.startsWith('claude ') && !claudeVersion.includes("isn't found"), `the Agents page lists Claude Code, found on this machine, as found (${claudeVersion})`)
  check((await settings.locator('.agent-row').count()) === 3, 'and every agent the app knows, found or not')
  check((await settings.getByLabel(/Work Claude account/).inputValue()) === '', 'no work Claude account to begin with')
  const personalLine = settings.locator('.account-line[data-account="personal"]')
  check(!!(await until(async () => (await personalLine.textContent()).includes('personal@example.com (max)'))), `the settings name who the usual account is (${await personalLine.textContent()})`)
  check((await settings.locator('.account-overrides').count()) === 0, 'and warn of no override, the app having none')
  await settings.getByLabel(/Work Claude account/).fill(workClaudeDir)
  await settings.getByRole('button', { name: 'Save' }).click()
  await until(async () => (await appDialogs().count()) === 0)
  const savedConfig = JSON.parse(readFileSync(path.join(scratch, 'profile', 'config.json'), 'utf8'))
  const savedNotify = savedConfig.notify
  check(savedNotify?.command === fakeNotify && savedNotify.desktop === undefined, 'Save keeps it in the app config, desktop notifications left on')
  check(savedConfig.workClaudeDir === workClaudeDir, 'and the work account\'s folder')

  // The card's Discuss menu, and Escape closing it, then the card.
  await page.locator('.column[data-list="todo"] .card').first().click()
  await page.locator('.card-modal').getByRole('button', { name: 'Discuss in…' }).click()
  await page.locator('.ctx-menu').last().waitFor()
  await page.keyboard.press('Escape')
  check((await page.locator('.ctx-menu').count()) === 0 && (await page.locator('.card-modal').count()) === 1, 'Escape closes the menu and leaves the card open')
  await page.keyboard.press('Escape')
  check(!!(await until(async () => (await page.locator('.card-modal').count()) === 0)), 'and a second Escape closes the card')

  // A plain shell in the panel.
  await newShell()
  await sleep(1500)
  await page.keyboard.type('echo corkboard-$((6*7))\n')
  const echoed = await until(async () => {
    const texts = await page.locator('.xterm-rows').allTextContents()
    return texts.some(t => t.includes('corkboard-42'))
  }, 10000)
  check(echoed, 'an interactive shell runs, in front')
  await shot('06-shell')

  // Copy and paste: Ctrl+C copies a selection instead of interrupting; the right-click menu pastes.
  const shellRows = page.locator('.xterm-host:visible .xterm-rows')
  const shellScreen = page.locator('.xterm-host:visible .xterm-screen') // over the rows: takes the clicks
  const clipboardText = () => app.evaluate(({ clipboard }) => clipboard.readText())
  await app.evaluate(({ clipboard }) => clipboard.writeText(''))
  await shellScreen.click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Select all' }).click()
  // macOS copies with Cmd+C through the Edit menu, which a key Playwright sends never reaches.
  if (process.platform !== 'darwin') {
    await page.keyboard.press('Control+C')
    check(!!(await until(async () => (await clipboardText()).includes('corkboard-42'), 5000)), 'Ctrl+C copies the selection from a terminal')
  }
  await app.evaluate(({ clipboard }) => clipboard.writeText('echo pasted-$((2*3))'))
  await shellScreen.click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Paste' }).click()
  await page.keyboard.press('Enter')
  const pasted = await until(async () => ((await shellRows.textContent()) ?? '').includes('pasted-6'), 10000)
  check(!!pasted, "the terminal menu's Paste types the clipboard into the shell")

  // Links: a URL printed as text, and an OSC 8 one (as Claude Code writes), each on its own row at
  // the top. A plain click leaves them be; Ctrl+click opens them in the browser.
  await page.keyboard.type("clear; printf 'https://example.com/plain\\n\\e]8;;https://example.com/osc8\\e\\\\docs\\e]8;;\\e\\\\\\n'\n")
  const linkRow = text => shellRows.locator('> div').filter({ hasText: new RegExp(`^${text}`) }).first()
  check(!!(await until(async () => (await linkRow('docs').count()) > 0, 5000)), 'the shell printed the links')
  const clickRow = async (text, ctrl) => {
    const box = await linkRow(text).boundingBox()
    await page.mouse.move(box.x + 12, box.y + box.height / 2)
    await sleep(200) // xterm finds the link on hover
    if (ctrl) await page.keyboard.down('ControlOrMeta') // Cmd+click on macOS
    await page.mouse.down()
    await page.mouse.up()
    if (ctrl) await page.keyboard.up('ControlOrMeta')
  }
  await clickRow('https://example.com/plain', false)
  await sleep(500)
  check(!openedUrls().includes('https://example.com/plain'), 'a plain click on a URL in a terminal opens nothing')
  await clickRow('https://example.com/plain', true)
  check(!!(await until(() => openedUrls().includes('https://example.com/plain'))), 'Ctrl+click opens a URL from a terminal')
  await clickRow('docs', true)
  check(!!(await until(() => openedUrls().includes('https://example.com/osc8'))), 'Ctrl+click opens an OSC 8 link from a terminal')

  // A tab popped out into its own window keeps its shell and what it printed, and docks back.
  // Read after two frames: a terminal gets its focus on a frame, and one hidden loses it on one.
  const xtermFocused = p =>
    p.evaluate(
      () =>
        new Promise(resolve =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => resolve(document.activeElement?.classList.contains('xterm-helper-textarea') ?? false)),
          ),
        ),
    )
  const rowsBeforePop = await page.locator('.session-row').count()
  const popTab = page.locator('.session-row').last()
  const popTitle = await popTab.locator('.term-title').textContent()
  const popWindow = app.waitForEvent('window')
  await popTab.click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Open in its own window' }).click()
  const pop = await popWindow
  check(!!(await until(async () => (await popTab.getAttribute('class')).includes('away'))) && (await page.locator('.session-row').count()) === rowsBeforePop, 'Open in its own window keeps the session in the side panel, marked away')
  check(!!(await until(async () => (await page.locator(`.agent-tab[data-session="${await popTab.getAttribute('data-session')}"]`).count()) === 0)), 'and its tab leaves the tab bar')
  const popRows = pop.locator('.xterm-rows')
  check(!!(await until(async () => ((await popRows.textContent()) ?? '').includes('example.com/plain'), 10000)), 'its window starts from what the shell printed so far')
  check((await pop.title()) === popTitle, `the window is titled after the session (${await pop.title()})`)
  check(!!(await until(() => xtermFocused(pop), 10000)), 'and its terminal has the focus')
  await pop.keyboard.type('echo popped-$((5*5))\n')
  check(!!(await until(async () => ((await popRows.textContent()) ?? '').includes('popped-25'), 10000)), 'typing in the pop-out reaches the shell')
  await pop.screenshot({ path: path.join(shots, '06-terminal-popout.png') })
  // A click on its row brings its window up rather than showing it here.
  const windowsBefore = app.windows().length
  await popTab.click()
  await sleep(300)
  check(app.windows().length === windowsBefore && (await page.locator(`.agent-tab[data-session="${await popTab.getAttribute('data-session')}"]`).count()) === 0, 'a click on its row brings its window up, and nothing more opens')
  await popTab.click({ button: 'right' })
  check((await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Back in the window' }).count()) === 1, "its menu has Back in the window")
  await page.keyboard.press('Escape')
  await pop.getByRole('button', { name: 'Back in the window' }).click()
  check(!!(await until(async () => !(await popTab.getAttribute('class')).includes('away'))), "the window's Back in the window brings it back")
  check(
    ((await page.locator('.session-row.active .term-title').textContent()) === popTitle) && (await page.locator('.session-view').isVisible()),
    'in front of the main area',
  )
  const dockedRows = page.locator('.xterm-host:visible .xterm-rows')
  check(
    !!(await until(async () => {
      const text = (await dockedRows.textContent()) ?? ''
      return text.includes('popped-25') && text.includes('example.com/plain')
    }, 10000)),
    'with everything it printed, in the panel and in its window',
  )
  check(!!(await until(() => xtermFocused(page), 10000)), 'the docked terminal takes the focus')
  await page.keyboard.type('echo docked-$((3*3))\n')
  check(!!(await until(async () => ((await dockedRows.textContent()) ?? '').includes('docked-9'), 10000)), 'and its shell runs on')
  // Dragged onto the main area, a session's row gives it a window of its own; its menu brings it back.
  const dragWindow = app.waitForEvent('window')
  await popTab.dragTo(page.locator('.workspace'))
  const dragged = await dragWindow.then(w => w, () => null)
  check(!!dragged && !!(await until(async () => (await popTab.getAttribute('class')).includes('away'))), 'a row dragged onto the main area opens its session in a window of its own')
  await popTab.click({ button: 'right' })
  await itemNamed('Back in the window').click()
  check(!!(await until(async () => !(await popTab.getAttribute('class')).includes('away'))), "its row's Back in the window brings it back")
  await until(() => xtermFocused(page), 10000)
  // *Own window*, in the header of the session in front, does the same.
  const headWindow = app.waitForEvent('window')
  await page.locator('.session-head').getByRole('button', { name: 'Own window' }).click()
  const headed = await headWindow.then(w => w, () => null)
  check(!!headed && !!(await until(async () => (await popTab.getAttribute('class')).includes('away'))), "the session header's Own window opens it in a window of its own")
  await headed.getByRole('button', { name: 'Back in the window' }).click()
  check(!!(await until(async () => !(await popTab.getAttribute('class')).includes('away'))), 'and that window gives it back')
  await until(() => xtermFocused(page), 10000)


  // Each tab's icon follows the title Claude Code sets; a turn that ends out of sight stands out.
  const shellTab = page.locator('.session-row').last()
  const shellIcon = () => shellTab.locator('.term-status').getAttribute('class')
  check((await shellIcon()).includes('shell'), 'a shell tab shows the shell icon')
  const runTurn =
    process.platform === 'win32'
      ? `& ${psQuote(process.execPath)} ${psQuote(fakeTurn)}`
      : `${shQuote(process.execPath)} ${shQuote(fakeTurn)}`
  await page.keyboard.type(`${runTurn}\n`)
  check(!!(await until(async () => (await shellIcon()).includes('working'), 10000)), 'Claude working: the tab spins')
  await shot('15-terminal-working')
  await page.locator('.session-row').first().click()
  const finished = await until(async () => (await shellIcon()).includes('finished'), 10000)
  check(!!finished && (await shellTab.getAttribute('class')).includes('attention'), 'a turn that ended in a session out of sight bolds its row')
  const waitingButton = page.locator('.tabbar .waiting-for-you')
  check(/^\d+ waiting for you$/.test((await waitingButton.textContent()) ?? ''), `the tab bar counts the sessions waiting (${await waitingButton.textContent()})`)
  await shot('16-terminal-finished')
  // It goes to the next one down the side panel, round to the top: the shell comes in turn.
  const shellId = await shellTab.getAttribute('data-session')
  for (let i = 0; i < 20 && (await page.locator('.session-row.active').getAttribute('data-session').catch(() => null)) !== shellId; i++) {
    await waitingButton.click()
    await sleep(100)
  }
  check((await page.locator('.session-row.active').getAttribute('data-session')) === shellId, 'n waiting for you goes through the sessions waiting, to the one that just finished')
  check((await shellIcon()).includes('waiting') && !(await shellTab.getAttribute('class')).includes('attention'), 'which clears its mark once in front: Claude waits')
  await sleep(300) // its terminal takes the focus on the next frame
  await page.keyboard.press('Enter')
  check(!!(await until(async () => (await shellIcon()).includes('shell'))), 'Claude gone: a shell again')
  // The program heard each change, in order (the fake turn starts at Claude's prompt, works, stops,
  // then leaves), with the status before it and the tab's title.
  const heard = await until(async () => {
    const turn = notifications().filter(l => !l.startsWith('test ')).map(l => l.split(' ').slice(0, 2).join(' '))
    return turn.join(',').includes('waiting shell,working waiting,waiting working,shell waiting') ? turn : null
  }, 10000)
  check(!!heard, `the notification program ran on each state change: ${notifications().join(' | ')}`)
  check(notifications().some(l => l === 'waiting working shell'), "with the tab's title (`shell`) as its third argument")
  // The window of the test is never in front, so the turn's end came as a desktop notification too.
  check(notices().join('|') === 'Claude is waiting for you\tshell', `the end of the turn showed a desktop notification: ${notices().join(' | ')}`)

  // ---- show_card, the tool the mod's pane presses ----
  // It brings the window up with the card's drawer open, which is why it is checked here and not
  // beside the other tools: a window in front shows no desktop notification, as just checked.
  const showed = await mcpTool(mcpUrl, mcpToken, 'show_card', { id: tackleId, board: mcpBoardKey })
  check(showed.id === tackleId, `show_card answers the card it is showing (${showed.id})`)
  check(
    !!(await until(async () => (await page.locator('.card-modal .card-id').textContent())?.trim() === tackleId)),
    'and the window opens its drawer',
  )
  // Its button, not Escape: the drawer leaves the focus in the terminal, and xterm hands the shell
  // the Escape too, which then reads the next key typed into it as a Meta chord.
  await page.locator('.card-modal').getByRole('button', { name: 'Close', exact: true }).click()

  // Middle-clicking a tab closes it, asking first while something runs in it.
  const tabCount = () => page.locator('.session-row').count()
  if (process.platform !== 'win32') {
    // Windows has no foreground job to ask the shell about: only a working Claude asks there.
    const tabs = await tabCount()
    // show_card put the board in front. Ctrl+` brings back the session shown last, which is how
    // the app gives it its focus: on a frame, which an offscreen window is slow to draw, so this
    // waits for the terminal to hold it rather than count on one. (A click on the terminal would
    // focus it at once, but collapse the selection the check below reads, and its menu's Paste
    // arrives bracketed, which the shell here takes literally.)
    await page.keyboard.press('Control+Backquote')
    const shellFocused = () =>
      page.evaluate(() => document.activeElement?.classList.contains('xterm-helper-textarea') ?? false)
    check(!!(await until(shellFocused, 10000)) && (await page.locator('.session-row.active').getAttribute('data-session')) === shellId, 'Ctrl+` brings the session shown last back to the front, its terminal focused')
    await page.keyboard.type('sleep 60\n')
    await sleep(800)
    // What the shell showed before the click says, if no question comes, whether `sleep` reached it.
    const busyShell = (await page.locator('.xterm-host:visible .xterm-rows').textContent()) ?? ''
    await shellTab.click({ button: 'middle' })
    const closeButton = page.getByRole('dialog').getByRole('button', { name: 'Close terminal' })
    const asked = !!(await until(async () => (await closeButton.count()) === 1, 5000))
    check(asked, `middle-clicking a busy tab asks first${asked ? '' : ` (the terminal: ${busyShell.trim()})`}`)
    if (!asked) throw new Error('the busy tab closed without asking')
    const busyText = (await page.getByRole('dialog').textContent()) ?? ''
    check(busyText.includes('sleep'), `and names what runs in it (${busyText})`)
    // Copy › Identifier left a card id in the selection that a middle click pastes on Linux.
    await sleep(300)
    const shellText = (await page.locator('.xterm-host:visible .xterm-rows').textContent()) ?? ''
    check(!shellText.includes(moverId), 'the middle click pastes nothing into the terminal')
    await shot('17-terminal-close-busy')
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
    check((await tabCount()) === tabs, 'Cancel keeps the tab')
    await shellTab.click({ button: 'middle' })
    await closeButton.click()
    check(!!(await until(async () => (await tabCount()) === tabs - 1, 5000)), 'confirming closes it')
  }
  const tabs = await tabCount()
  await newShell()
  await until(async () => (await tabCount()) === tabs + 1, 10000)
  await sleep(1500)
  await page.locator('.session-row').last().click({ button: 'middle' })
  const closedIdle = await until(async () => (await tabCount()) === tabs, 5000)
  check(!!closedIdle && (await page.getByRole('dialog').count()) === 0, 'middle-clicking an idle shell closes it without asking')

  // ---- the tab bar's rows: a project with sessions has one, its board's tab first, then its sessions' ----
  {
    const agentTabs = page.locator('.agent-tab')
    const agentIds = () => agentTabs.evaluateAll(els => els.map(el => el.dataset.session))
    const frontTab = () => page.locator('.agent-tab.active').getAttribute('data-session', { timeout: 2000 }).catch(() => null)
    const rowOf = id => page.locator(`.session-row[data-session="${id}"]`)
    const tabOf = id => page.locator(`.agent-tab[data-session="${id}"]`)
    const rowIds = () => page.locator('.session-row:not(.away)').evaluateAll(els => els.map(el => el.dataset.session))
    // The project's row of the bar, and the sessions with a tab on it, in its order.
    const mainRow = tabRow(mainProject)
    const mainTabs = () => mainRow.locator('.agent-tab').evaluateAll(els => els.map(el => el.dataset.session))
    await showMain()
    check(
      (await boardInFront(page)) && (await page.locator('.tab.active').getAttribute('title')) === mainKey(),
      'a click on a project in the side panel shows its board, its tab the one lit',
    )
    check(
      (await mainRow.locator('.tab-head .tab.active').count()) === 1 && (await mainTabs()).length > 0 && (await mainTabs()).length === (await agentTabs.count()),
      `with a board in front its sessions' tabs stay in sight, on its row after its board's (${(await mainTabs()).length} of them)`,
    )
    await shot('30-board-in-front')

    // A new session gets a tab of its own, at the end of its project's row, and comes to the front.
    await newShell()
    const shellA = await until(async () => (await sessionInFront(page)) && (await frontTab()))
    check(!!shellA && (await mainTabs()).at(-1) === shellA, "a new terminal comes to the front, its own tab at the end of its project's row")
    check(
      JSON.stringify([...(await agentIds())].sort()) === JSON.stringify([...(await rowIds())].sort()),
      `every running session has a tab (${(await agentIds()).length} tabs, ${(await rowIds()).length} sessions)`,
    )
    check(
      (await mainRow.locator('.tab-head .tab').getAttribute('title')) === mainKey() && (await page.locator('.tab.active').count()) === 0,
      "its project's board stays the first button of the row, unlit while the session is in front",
    )
    // The board's tab stays put at the row's start, and the sessions' scroll in their own strip
    // to its right (the new one, lit, may have scrolled the first ones out of it).
    const headBox = await mainRow.locator('.tab-head').boundingBox()
    const stripBox = await mainRow.locator('.tab-strip').boundingBox()
    const litBox = await tabOf(shellA).boundingBox()
    check(
      stripBox.x >= headBox.x + headBox.width && Math.abs(stripBox.y - headBox.y) <= 1 && litBox.x >= stripBox.x - 1 && Math.abs(litBox.y - headBox.y) <= 1,
      "the sessions' tabs follow the board's on the same row",
    )
    const aTab = tabOf(shellA)
    // A shell runs no agent: its tab has no agent's mark, as its row has none.
    check(
      (await aTab.locator('.term-status').count()) === 1 &&
        (await aTab.locator('.agent-mark').count()) === (await rowOf(shellA).locator('.agent-mark').count()) &&
        (await aTab.locator('.tab-title').textContent()) === (await rowOf(shellA).locator('.term-title').textContent()),
      `its tab shows its status, its agent and its title (${await aTab.textContent()})`,
    )
    await shot('31-session-in-front')
    check((await page.locator('.mode-switch').count()) === 0, 'the bar has no Boards | Agents switch: both are in it at once')

    // Ctrl+` goes between the board and the session, each on the tab that was lit.
    await page.keyboard.press('Control+Backquote')
    check(
      !!(await until(async () => (await boardInFront(page)) && (await page.locator('.board-pane').count()) === 1)) &&
        (await page.locator('.tab.active').getAttribute('title')) === mainKey(),
      'Ctrl+` goes to the board that was in front',
    )
    await page.keyboard.press('Control+Backquote')
    check(!!(await until(async () => (await sessionInFront(page)) && (await frontTab()) === shellA)), 'and back to the session that was in front')
    const otherTab = (await mainTabs()).find(id => id !== shellA)
    await tabOf(otherTab).click()
    check(!!(await until(async () => (await frontTab()) === otherTab && (await rowOf(otherTab).getAttribute('class')).includes('active'))), 'a click on a tab brings its session to the front, its row lit')
    // The row's first button is the way from a session to its project's board, one click away.
    await mainRow.locator('.tab-head .tab').click()
    check(
      !!(await until(async () => (await page.locator('.tab.active').getAttribute('title').catch(() => '')) === mainKey())) &&
        (await boardInFront(page)) &&
        (await tabOf(otherTab).count()) === 1,
      "the row's first button shows the project's board, the session's tab still beside it",
    )
    await page.keyboard.press('Control+Backquote')
    check(!!(await until(async () => (await frontTab()) === otherTab)), 'and Ctrl+` goes back to the session left there, not the one opened last')
    check(
      !!(await until(async () => {
        const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('corkboard.ui') ?? '{}'))
        return saved.mode === 'agents' && saved.activeTerminal === otherTab && saved.activeTab === mainKey()
      })),
      'what is in front, and the board and the session shown last, are saved with the layout',
    )

    // A tab dragged along its row takes its new place: the second onto the first, both in sight.
    await mainRow.locator('.tab-strip').evaluate(el => (el.scrollLeft = 0))
    const before = await mainTabs()
    const from = await tabOf(before[1]).boundingBox()
    const to = await tabOf(before[0]).boundingBox()
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(from.x + from.width / 2 - 10, from.y + from.height / 2, { steps: 3 })
    await page.mouse.move(to.x + 4, to.y + to.height / 2, { steps: 15 })
    await page.mouse.up()
    await sleep(150)
    const dragged = [before[1], before[0], ...before.slice(2)]
    check(!!(await until(async () => JSON.stringify(await mainTabs()) === JSON.stringify(dragged))), `dragging the second session tab onto the first puts it first (${(await mainTabs()).length} tabs)`)
    // The drag clicked nothing: the tab in front is still the one clicked before.
    check((await frontTab()) === otherTab, 'and the tab in front stays the same')

    // The row's + opens a blank terminal, in the code folder of the row's project.
    const count = await agentTabs.count()
    await tabOf(shellA).click()
    await mainRow.locator('.agent-new').click()
    const shellB = await until(async () => (await agentTabs.count()) === count + 1 && (await frontTab()) !== shellA && (await frontTab()))
    const cwdOf = async id => ((await rowOf(id).getAttribute('title')) ?? '').split('\n').at(-1)
    check(!!shellB && (await rowOf(shellB).locator('.term-status').getAttribute('class')).includes('shell'), "a row's + opens a new terminal, a shell, in front")
    check(!!shellB && (await mainTabs()).at(-1) === shellB && (await cwdOf(shellB)) === (await cwdOf(shellA)), `on that row, in the code folder of its project (${await cwdOf(shellB)})`)
    // A row with more tabs than fit scrolls sideways: a session brought to the front from the side
    // panel has its tab scrolled into sight, here the last one from the row's start.
    const strip = mainRow.locator('.tab-strip')
    const inSight = async id => {
      const box = await strip.boundingBox()
      const tab = await tabOf(id).boundingBox()
      return !!box && !!tab && tab.x >= box.x - 1 && tab.x + tab.width <= box.x + box.width + 1
    }
    await rowOf(shellA).click()
    await until(async () => (await frontTab()) === shellA)
    await strip.evaluate(el => (el.scrollLeft = 0))
    const overflows = await strip.evaluate(el => el.scrollWidth > el.clientWidth + 1)
    await rowOf(shellB).click()
    check(
      !!(await until(async () => (await frontTab()) === shellB && (await inSight(shellB)))),
      `a session brought to the front has its tab in sight, scrolled to in a row with more tabs than fit (${overflows ? 'this one has' : 'this one fits'})`,
    )
    // The wheel, up and down, scrolls such a row sideways. Made narrow here, so it overflows at
    // whatever width the window has.
    await strip.evaluate(el => {
      el.style.maxWidth = '120px'
      el.scrollLeft = 0
    })
    const narrowBox = await strip.boundingBox()
    await page.mouse.move(narrowBox.x + narrowBox.width / 2, narrowBox.y + narrowBox.height / 2)
    await page.mouse.wheel(0, 100)
    check(!!(await until(() => strip.evaluate(el => el.scrollLeft > 0))), `the wheel over a row with more tabs than fit scrolls it sideways (${await strip.evaluate(el => el.scrollLeft)})`)
    await strip.evaluate(el => (el.style.maxWidth = ''))

    // A middle click on a tab ends its session, asking first even when nothing runs in it.
    await mainRow.locator('.agent-new').click()
    const shellC = await until(async () => ![shellA, shellB].includes(await frontTab()) && (await frontTab()))
    await sleep(1500)
    await tabOf(shellC).click({ button: 'middle' })
    const endIdle = appDialogs().getByRole('button', { name: 'Close terminal' })
    check(!!(await until(async () => (await endIdle.count()) === 1, 5000)), "a middle click on an idle shell's tab asks before ending it")
    await endIdle.click()
    check(
      !!(await until(async () => (await rowOf(shellC).count()) === 0 && (await tabOf(shellC).count()) === 0)),
      'and once confirmed, the session ends: its tab and its row go',
    )
    check((await frontTab()) === shellB, 'and the tab beside it comes to the front')

    // Closing an idle shell's tab ends it.
    await sleep(1500)
    await tabOf(shellB).locator('.tab-close').click()
    check(
      !!(await until(async () => (await rowOf(shellB).count()) === 0 && (await tabOf(shellB).count()) === 0)) && (await appDialogs().count()) === 0,
      "closing an idle shell's tab ends it, without asking",
    )
    check((await frontTab()) === shellA, 'and the tab beside it comes to the front')

    if (process.platform !== 'win32') {
      // With a program running in it, closing the tab hides it: the session runs on in the side panel.
      await sleep(300)
      await page.keyboard.type('sleep 60\n')
      await sleep(800)
      await tabOf(shellA).locator('.tab-close').click()
      check(
        !!(await until(async () => (await tabOf(shellA).count()) === 0)) && (await rowOf(shellA).count()) === 1 && (await appDialogs().count()) === 0,
        'closing the tab of a terminal running a command hides the tab, and the session stays in the side panel',
      )
      check((await rowOf(shellA).getAttribute('class')).includes('tabless'), 'its row says its tab is closed')
      await rowOf(shellA).click()
      check(!!(await until(async () => (await tabOf(shellA).count()) === 1 && (await frontTab()) === shellA)), 'a click on its row brings its tab back, in front')
      // A middle click on the tab ends the session, asking first; cancelled, it runs on, its tab in the bar.
      await tabOf(shellA).click({ button: 'middle' })
      const endFromTab = appDialogs().getByRole('button', { name: 'Close terminal' })
      check(!!(await until(async () => (await endFromTab.count()) === 1, 5000)), 'a middle click on a tab asks before ending its session')
      await appDialogs().getByRole('button', { name: 'Cancel' }).click()
      check(
        !!(await until(async () => (await appDialogs().count()) === 0)) && (await tabOf(shellA).count()) === 1 && (await rowOf(shellA).count()) === 1,
        'and cancelled, the session runs on, its tab still in the bar',
      )
      await tabOf(shellA).locator('.tab-close').click()
      await until(async () => (await tabOf(shellA).count()) === 0)
      // A middle click on its row in the side panel ends it, asking first while the command runs.
      await rowOf(shellA).click({ button: 'middle' })
      const endIt = appDialogs().getByRole('button', { name: 'Close terminal' })
      check(!!(await until(async () => (await endIt.count()) === 1, 5000)), 'a middle click on a busy session in the side panel asks first')
      await endIt.click()
      check(!!(await until(async () => (await rowOf(shellA).count()) === 0)), 'and ends it once confirmed')
    } else {
      await rowOf(shellA).click({ button: 'middle' })
      await appDialogs().getByRole('button', { name: 'Close terminal' }).click({ timeout: 1500 }).catch(() => {})
      await until(async () => (await rowOf(shellA).count()) === 0)
    }

    // *n waiting for you*, at the end of the bar's last row, goes from a board to the session waiting.
    await toBoards()
    const waiting = page.locator('.tabbar .waiting-for-you')
    if (await waiting.count()) {
      check((await page.locator('.tabbar .tab-row').last().locator('.waiting-for-you').count()) === 1, 'n waiting for you ends the last row of the bar')
      await waiting.click()
      check(!!(await until(async () => (await sessionInFront(page)) && !!(await frontTab()))), 'n waiting for you, from a board, brings the session waiting to the front')
      await toBoards()
    }
  }

  // ---- a finished card shows no session badge; an open one does ----
  await showMain()
  await page.getByRole('tab', { name: 'Board', exact: true }).click()
  await page.locator('.filter').fill(COMMITTED)
  await page.locator(`.card[data-card="${COMMITTED}"]`).first().waitFor()
  check(readFileSync(cardFileOf(COMMITTED), 'utf8').includes('sessions:') && (await page.locator(`.card[data-card="${COMMITTED}"] .badge.session`).count()) === 0, 'a card in Done keeps its sessions but shows no session badge')
  await page.locator('.filter').fill('')
  check((await page.locator('.column[data-list="todo"] .badge.session').count()) > 0, 'an open card with sessions shows the badge')


  // ---- project colours: a theme picked in the settings, shown at once, saved to theme.json ----
  const rootToken = name => page.evaluate(n => document.documentElement.style.getPropertyValue(n), name)
  // Count the crossfades: a theme change goes through a view transition, a pick in the editor doesn't.
  await page.evaluate(() => {
    const start = document.startViewTransition.bind(document)
    window.fades = 0
    document.startViewTransition = update => (window.fades++, start(update))
  })
  const fades = () => page.evaluate(() => window.fades)
  /** The project's settings from its row's menu, which opens them on its General, then a section. */
  const openProjectSettings = async (section = 'colours') => {
    await page.locator('.project-row').first().click({ button: 'right' })
    await page.locator('.ctx-menu').getByRole('menuitem', { name: /Project settings…/ }).click()
    await page.getByRole('dialog').locator('.set-nav [data-section="project"][aria-current="page"]').waitFor()
    if (section !== 'project') await settingsSection(section)
  }
  await openProjectSettings()
  const dialog = page.getByRole('dialog')
  check((await dialog.locator('.theme-tile .theme-preview').count()) === 10, 'Colours shows a tile with a preview for the default and each theme')
  await dialog.getByRole('button', { name: 'Cork' }).click()
  check((await rootToken('--bg')) === '#1f1610', 'picking Cork repaints the window before saving')
  await dialog.getByRole('button', { name: 'Tide' }).click()
  check((await fades()) === 0, 'picks in the theme editor swap the colours without a fade')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  check(!!(await until(async () => (await rootToken('--bg')) === '')), 'Cancel puts the colours back')
  await openProjectSettings()
  await dialog.getByRole('button', { name: 'Cork' }).click()
  await dialog.getByLabel('Accent hex').fill('#e0a96d')
  check((await rootToken('--accent')) === '#e0a96d', 'a hex typed in a colour field shows at once')
  await shot('18-theme-settings')
  await dialog.getByRole('button', { name: 'Save' }).click()
  const themeFile = path.join(root, 'theme.json')
  const savedTheme = await until(() => existsSync(themeFile) && JSON.parse(readFileSync(themeFile, 'utf8')))
  check(savedTheme?.colors?.background === '#1f1610' && savedTheme?.colors?.accent === '#e0a96d' && !savedTheme?.name, `Save writes theme.json at the board repo's root (${JSON.stringify(savedTheme)})`)
  check((await rootToken('--bg')) === '#1f1610', 'and the window keeps the colours')
  check((await page.locator('.project-row .theme-swatch').count()) === 1, 'the side panel shows the project its swatch')
  const boardLogHas = text => execFileSync('git', ['log', '--format=%B', '-10'], { cwd: root }).toString().includes(text)
  check(!!(await until(() => boardLogHas("Add the project's theme"), 12000)), 'the board repo commits the theme')
  await shot('19-theme-cork')
  // A Claude session (or the other machine) changes the file: the window follows.
  writeFileSync(themeFile, `${JSON.stringify({ name: 'Cork', colors: { background: '#1f1610', accent: '#d9a46c' } }, null, 2)}\n`)
  check(!!(await until(async () => (await rootToken('--accent')) === '#d9a46c')), 'a theme.json edited on disk shows up live')
  await showMain()
  const heading = () => dialog.getByRole('heading', { level: 2 }).textContent()
  check((await page.locator('.board-head').getByRole('button', { name: 'Terminal' }).count()) === 0, "the board header has no Terminal button: the project's New terminal does it")
  await page.locator('.board-head').getByRole('button', { name: 'Board settings', exact: true }).click()
  const current = () => dialog.locator('.set-nav [aria-current="page"]').getAttribute('data-section')
  check((await heading()) === MAIN.title && (await current()) === 'board', `the header's Board settings opens the settings on the board's General (${await heading()})`)
  check((await dialog.locator('.set-grp').nth(2).textContent()) === `Board · ${MAIN.title}`, 'its scope in the nav names the board')
  check((await dialog.getByLabel('Title').inputValue()) === MAIN.title, 'with its title to edit')
  check((await dialog.locator('.theme-pointer').textContent()).includes('Cork'), 'board settings name the project colours')
  await settingsSection('repos')
  const repoGroup = dialog.locator('.sg-wrap', { has: page.getByLabel('Shared path') })
  check((await repoGroup.getByRole('textbox').count()) === 2, 'the code repo fields sit together in one box')
  check(/Uses .+: /.test(await dialog.locator('.code-repo-used').textContent()), 'and say which path is in use and why')
  check((await repoGroup.locator('.where.machine').count()) === 1 && (await repoGroup.locator('.where.repo').count()) === 1, "this machine's path is marked as this machine's, the shared one as the board repo's")
  await shot('18b-board-settings')
  await settingsSection('board')
  await dialog.locator('.theme-pointer').getByRole('button').click()
  check((await heading()) === 'Colours' && (await current()) === 'colours', "and its colours button opens the project's Colours in the same window")
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await page.locator('.board-head').getByRole('button', { name: 'Project settings', exact: true }).click()
  check((await current()) === 'project', "the header's Project settings opens the project's General")
  check((await page.locator('.board-head .head-settings .theme-swatch').count()) === 1, 'and carries the project swatch')
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  // ---- a project icon: picked in the settings, scaled down, shown in place of the swatch ----
  const iconPng = Buffer.from(
    await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 200
      canvas.height = 100
      const context = canvas.getContext('2d')
      context.fillStyle = '#e0a96d'
      context.fillRect(0, 0, 200, 100)
      return canvas.toDataURL('image/png').split(',')[1]
    }),
    'base64',
  )
  await openProjectSettings()
  await dialog.locator('input[type=file]').setInputFiles({ name: 'moon.png', mimeType: 'image/png', buffer: iconPng })
  check(!!(await until(async () => (await dialog.locator('.icon-preview .project-icon').count()) === 1)), 'a picked image shows in the project settings')
  await dialog.getByRole('button', { name: 'Save' }).click()
  const projectFile = path.join(root, 'project.json')
  const savedIcon = await until(() => existsSync(projectFile) && JSON.parse(readFileSync(projectFile, 'utf8')).icon)
  check(typeof savedIcon === 'string' && savedIcon.startsWith('data:image/png;base64,'), 'Save writes the icon to project.json as a data URI')
  const iconSize = await page.evaluate(
    src => new Promise(resolve => {
      const image = new Image()
      image.onload = () => resolve([image.naturalWidth, image.naturalHeight])
      image.onerror = () => resolve([0, 0])
      image.src = src
    }),
    savedIcon || '',
  )
  check(iconSize[0] === 64 && iconSize[1] === 32, `scaled down to 64 px, its proportions kept (${iconSize.join('×')})`)
  check(
    !!(await until(async () => (await page.locator('.project-row .project-icon').count()) === 1)) &&
      (await page.locator('.project-row .theme-swatch').count()) === 0,
    'the side panel shows the icon in place of the swatch',
  )
  check((await page.locator('.board-head .head-settings .project-icon').count()) === 1, "and so does the header's Project settings button")
  check(!!(await until(() => boardLogHas("Set the project's icon"), 12000)), 'the board repo commits the icon')
  await openProjectSettings()
  await dialog.getByRole('button', { name: 'Clear', exact: true }).click()
  await dialog.getByRole('button', { name: 'Save' }).click()
  check(!!(await until(() => !existsSync(projectFile))), 'clearing the icon takes it out of project.json (and the file, with nothing else in it)')
  check(!!(await until(async () => (await page.locator('.project-row .theme-swatch').count()) === 1)), 'and the swatch is back')

  // ---- colours and an icon suggested from the code repo, by a headless `claude -p` ----
  // A logo in the code repo for the stand-in to name, as a repo's own favicon or build icon is.
  mkdirSync(path.join(codeRepo, 'build'), { recursive: true })
  writeFileSync(path.join(codeRepo, 'build', 'icon.png'), iconPng)
  const themeBefore = readFileSync(themeFile, 'utf8')
  await openProjectSettings()
  const suggestButton = dialog.getByRole('button', { name: /Suggest from the code repo/ })
  const codeFolder = dialog.getByLabel(/Code folder on this machine/)
  check(await suggestButton.isDisabled(), 'with no code folder saved for the project, Suggest from the code repo is off')
  // A repo that is not this project's code repo: the stand-in answers prose, which is no answer.
  await settingsSection('project')
  await codeFolder.fill(otherMachine)
  await dialog.getByRole('button', { name: 'Save' }).click()
  await openProjectSettings()
  check(await suggestButton.isEnabled(), 'with one, it is on')
  await suggestButton.click()
  check(!!(await until(async () => (await dialog.locator('.suggest-spinner').count()) === 1)), 'it waits for Claude with a spinner')
  check(
    !!(await until(async () => (await dialog.locator('.suggest-error').count()) === 1, 30000)),
    'an answer it cannot read is said so in the modal',
  )
  check(readFileSync(themeFile, 'utf8') === themeBefore && !existsSync(projectFile), 'and nothing is written')
  await dialog.getByRole('button', { name: 'Close' }).click()
  check((await heading()) === 'Colours' && (await suggestButton.count()) === 1, 'Close goes back to the Colours section')
  await settingsSection('project')
  await codeFolder.fill(codeRepo)
  await dialog.getByRole('button', { name: 'Save' }).click()
  await openProjectSettings()
  await suggestButton.click()
  const accept = dialog.getByRole('button', { name: 'Accept' })
  check(!!(await until(async () => (await accept.count()) === 1, 30000)), 'in the code repo, the answer comes back as a preview')
  check((await dialog.locator('.suggest-colors .suggest-color').count()) === 8, 'of every base colour')
  check((await dialog.locator('.suggest .icon-preview .project-icon').count()) === 1, 'with the icon it named in the repo')
  check((await dialog.locator('.suggest-notes').textContent()).includes('app.css'), 'and where it says the colours came from')
  check((await rootToken('--accent')) === SUGGESTED.colors.accent, 'the window wears them while they are only proposed')
  check(readFileSync(themeFile, 'utf8') === themeBefore, 'and still nothing is written')
  await shot('19b-suggest-theme')
  await accept.click()
  const suggestedTheme = await until(() => {
    const theme = JSON.parse(readFileSync(themeFile, 'utf8'))
    return theme.colors?.accent === SUGGESTED.colors.accent && theme
  })
  check(suggestedTheme?.name === SUGGESTED.name, `Accept writes the theme to theme.json (${JSON.stringify(suggestedTheme)})`)
  const suggestedIcon = await until(() => existsSync(projectFile) && JSON.parse(readFileSync(projectFile, 'utf8')).icon)
  check(
    typeof suggestedIcon === 'string' && suggestedIcon.startsWith('data:image/png;base64,'),
    'and the image it found to project.json, scaled down as a picked one is',
  )
  check(!!(await until(async () => (await dialog.locator('.icon-preview .project-icon').count()) === 1)), 'the settings are back, showing it')
  check(
    suggestCalls().length === 2 && suggestCalls().every(c => c.includes('Answer with one JSON object')),
    `both tries ran \`claude -p\` for JSON (${suggestCalls().length})`,
  )
  // The rest of the run expects this project in its Cork colours, with no icon and no code folder
  // of its own: put all three back.
  await dialog.getByRole('button', { name: 'Clear', exact: true }).click()
  await settingsSection('project')
  await codeFolder.fill('')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await until(() => !existsSync(projectFile))
  writeFileSync(themeFile, themeBefore)
  await until(async () => (await rootToken('--bg')) === '#1f1610')

  // ---- projects: add one, move a board into it, delete a board with cards ----
  // The side panel's own space has a menu: below the projects, and its header. A row keeps its own.
  await until(async () => (await appDialogs().count()) === 0)
  const treeBox = await page.locator('.sidebar .tree').boundingBox()
  // A locator's click, which waits for the point to reach the tree: the colours' crossfade (a view
  // transition) covers the window for a moment after the icon was cleared.
  await page.locator('.sidebar .tree').click({ button: 'right', position: { x: treeBox.width / 2, y: treeBox.height - 12 } })
  const panelAdd = page.locator('.ctx-menu').getByRole('menuitem', { name: 'Add project…' })
  check(!!(await until(async () => (await panelAdd.count()) === 1)), 'a right-click below the projects offers Add project…')
  await panelAdd.click()
  check(!!(await until(async () => (await page.getByRole('dialog').getByLabel('Board repo folder').count()) === 1)), 'which opens the Add project dialog')
  await page.keyboard.press('Escape')
  await until(async () => (await appDialogs().count()) === 0)
  await page.locator('.sidebar-head .brand').click({ button: 'right' })
  check((await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Add project…' }).count()) === 1, "and so does a right-click on the side panel's header")
  await page.keyboard.press('Escape')
  await page.locator('.project-row').first().click({ button: 'right' })
  const rowMenuItems = await page.locator('.ctx-menu [role="menuitem"]').allTextContents()
  check(!rowMenuItems.some(t => t.includes('Add project')) && rowMenuItems.some(t => t.includes('New board')), "a project's row keeps its own menu")
  await page.keyboard.press('Escape')
  const second = path.join(scratch, 'second-board')
  await page.locator('.sidebar-head').getByRole('button', { name: '+' }).click()
  await page.getByRole('dialog').getByLabel('Board repo folder').fill(second)
  await page.getByRole('dialog').getByLabel(/^Name/).fill('Side project')
  // A folder with no board: the project's main board is made with it.
  const boardTitleField = page.getByRole('dialog').getByLabel('Board title')
  check(!!(await until(async () => (await boardTitleField.count()) === 1)), 'Add project on a new folder asks for its main board')
  const askedKey = await page.getByRole('dialog').getByLabel('Card key').inputValue()
  check((await boardTitleField.inputValue()) === 'Side project' && askedKey === 'SP', `titled after the project, its key derived (${askedKey})`)
  await page.getByRole('dialog').getByRole('button', { name: 'Add project' }).click()
  await page.locator('.project-row', { hasText: 'Side project' }).waitFor()
  check(existsSync(path.join(second, '.git')), 'a new project folder becomes a git repo')
  const sideMeta = await until(() => existsSync(path.join(second, 'side-project', 'board.json')) && JSON.parse(readFileSync(path.join(second, 'side-project', 'board.json'), 'utf8')))
  check(sideMeta?.title === 'Side project' && sideMeta?.key === 'SP' && sideMeta?.lists?.length === 3, 'with its main board, the default lists in it')
  check(JSON.parse(readFileSync(path.join(second, 'project.json'), 'utf8')).board === 'side-project', 'named in its project.json')
  check(!!(await until(async () => ((await page.locator('.tab.active').getAttribute('title')) ?? '') === 'side-project:side-project')), 'and opened')
  check((await page.locator('.project[data-project="side-project"] .empty-project').count()) === 0, 'so the project offers no + New board')
  check((await page.locator('.sidebar-foot').getByRole('button', { name: /Add project/ }).count()) === 0, 'the + beside the title replaces the footer\'s Add project link')
  check(existsSync(path.join(second, 'CLAUDE.md')) && existsSync(path.join(second, 'README.md')), 'with a README and a CLAUDE.md')
  check((await page.locator('.guide-offer').count()) === 0, 'so neither project offers a CLAUDE.md')
  check((await page.locator('.project-row').count()) === 2, 'the side panel shows both projects')
  // With a session in front the window wears the colours of that session's project, not of the
  // board shown last: a shell of the Cork-coloured project, with the unthemed Side project's board
  // last in front.
  {
    check(!!(await until(async () => (await rootToken('--bg')) === '')), "the Side project's board shows the app's own colours")
    const sessionRow = id => page.locator(`.session-row[data-session="${id}"]`)
    const sessionIds = () => page.locator('.session-row').evaluateAll(els => els.map(el => el.dataset.session))
    const before = await sessionIds()
    await newShell()
    const shell = await until(async () => (await sessionIds()).find(id => !before.includes(id)), 10000)
    check(
      !!shell && !!(await until(async () => (await sessionInFront(page)) && (await rootToken('--bg')) === '#1f1610')),
      "a session of the themed project in front puts the window in that project's colours",
    )
    // Two projects, one with sessions: it has a row of its own, and the other's tab is on the last
    // row, which ends the bar.
    const places = async () => JSON.stringify(await tabPlaces())
    const apart = JSON.stringify([
      { project: mainProject, row: mainProject },
      { project: 'side-project', row: null },
    ])
    check((await places()) === apart, `a project with sessions has its own row, one with none has its tab on the last row (${await places()})`)
    check(
      (await page.locator('.tabbar .tab-row').evaluateAll(els => els.map(el => el.dataset.project ?? 'projects').join(' '))) === `${mainProject} projects`,
      "the rows of sessions come first, the other projects' tabs last",
    )
    // Each row wears its own project's colours, not the window's: the Cork project's row its own,
    // the last row (of several projects) the app's while the window is Cork-coloured.
    const rowToken = (row, name) => row.evaluate((el, n) => getComputedStyle(el).getPropertyValue(n).trim(), name)
    check(
      (await rowToken(tabRow(mainProject), '--bg')) === '#1f1610' && (await rowToken(page.locator('.tabbar .tab-row.projects'), '--bg')) === '#161616',
      "a project's row of the tab bar wears its colours, the last row the app's own under a themed window",
    )
    await shot('32-rows-two-projects')
    await page.locator('.tabbar .tab-row.projects .tab[data-project="side-project"]').click()
    check(
      !!(await until(async () => (await rootToken('--bg')) === '')) && (await boardInFront(page)) && (await page.locator('.tab.active').getAttribute('data-project')) === 'side-project',
      "a click on the other project's tab shows its board, in its own colours again",
    )
    // A session of its own gives the Side project a row too, under the first project's, as the
    // side panel lists them; its board's tab moves to the head of it.
    await newShell('side-project')
    const sideShell = await until(async () => (await sessionIds()).find(id => !before.includes(id) && id !== shell), 10000)
    const both = JSON.stringify([
      { project: mainProject, row: mainProject },
      { project: 'side-project', row: 'side-project' },
    ])
    check(!!sideShell && !!(await until(async () => (await places()) === both)), `a session opened for the other project gives it a row of its own, its board's tab at its head (${await places()})`)
    check(
      (await tabRow('side-project').locator(`.agent-tab[data-session="${sideShell}"].active`).count()) === 1 &&
        (await tabRow(mainProject).locator(`.agent-tab[data-session="${sideShell}"]`).count()) === 0 &&
        (await page.locator('.tabbar .tab-row.projects').count()) === 0,
      "its session's tab is on that row and no other, and with every project on a row the bar has no last row of tabs",
    )
    // With the unthemed project's session in front (the window in the app's colours), the Cork
    // project's row keeps its own, and its lit row the app's.
    check(
      !!(await until(async () => (await rootToken('--bg')) === '')) &&
        (await rowToken(tabRow(mainProject), '--bg')) === '#1f1610' &&
        (await rowToken(tabRow('side-project'), '--bg')) === '#161616' &&
        (await rowToken(tabRow(mainProject), 'background-color')) !== (await rowToken(tabRow('side-project'), 'background-color')),
      "each row of the tab bar shows its own project's colours, whichever project the window shows",
    )
    // Each row's sessions follow its own board's tab, not the widest one of the bar.
    const gaps = await page.locator('.tabbar .tab-row').evaluateAll(rows =>
      rows.map(row => Math.round(row.querySelector('.tab-strip').getBoundingClientRect().x - row.querySelector('.tab-head .tab').getBoundingClientRect().right)),
    )
    check(gaps.length === 2 && gaps[0] === gaps[1] && gaps[0] <= 16, `each row's sessions start right after its board's tab (${gaps.join(', ')})`)
    await shot('33-rows-a-row-each')
    // The Side project's + opens a terminal in its own row, not in the project that was in front.
    await tabRow(mainProject).locator('.tab-head .tab').click()
    await until(() => boardInFront(page))
    await tabRow('side-project').locator('.agent-new').click()
    const sidePlus = await until(async () => (await sessionIds()).find(id => !before.includes(id) && id !== shell && id !== sideShell), 10000)
    check(
      !!sidePlus && !!(await until(async () => (await tabRow('side-project').locator(`.agent-tab[data-session="${sidePlus}"].active`).count()) === 1)),
      "a row's + opens its terminal for that row's project, whichever project was in front",
    )
    // The session in front ended: the tab beside it on its row takes its place, and after the
    // row's last one, its project's board, the row's first button.
    await sleep(1500)
    await sessionRow(sidePlus).click({ button: 'middle' })
    check(
      !!(await until(async () => (await sessionRow(sidePlus).count()) === 0 && (await tabRow('side-project').locator(`.agent-tab[data-session="${sideShell}"].active`).count()) === 1, 5000)),
      'the session in front ended, the one beside it on its row comes to the front',
    )
    await sessionRow(sideShell).click({ button: 'middle' })
    check(
      !!(await until(async () => (await sessionRow(sideShell).count()) === 0 && (await boardInFront(page)) && (await page.locator('.tab.active').getAttribute('data-project').catch(() => '')) === 'side-project', 5000)),
      "the last session of a row ended, its project's board comes to the front, not another project's session",
    )
    // Its sessions ended, the project needs no row: its tab is back on the last one.
    check(!!(await until(async () => (await places()) === apart)), `a project whose last session ended gives its row up, its tab back on the last row (${await places()})`)
    await sessionRow(shell).click({ button: 'middle' })
    await until(async () => (await sessionRow(shell).count()) === 0, 5000)
    check((await boardInFront(page)) && (await page.locator('.tab.active').getAttribute('data-project')) === 'side-project', "a session ended out of sight changes nothing in front")
    await toBoards()
  }
  // ---- the project tabs reorder by dragging them; leaving the bar cancels (but onto the main area) ----
  // Drags a tab sideways to the left edge of another and drops it there; with `leave`, it goes on
  // out of its bar to that point of the window before the drop.
  const dragTab = async (from, to, leave) => {
    const fb = await from.boundingBox()
    const tb = await to.boundingBox()
    const y = fb.y + fb.height / 2
    await page.mouse.move(fb.x + fb.width / 2, y)
    await page.mouse.down()
    await page.mouse.move(fb.x + fb.width / 2 - 10, y, { steps: 3 })
    await page.mouse.move(tb.x + 4, y, { steps: 15 })
    if (leave) await page.mouse.move(leave.x, leave.y, { steps: 6 })
    await page.mouse.up()
    // dnd-kit swallows clicks for 50 ms after a drop (the one a drop would otherwise make).
    await sleep(150)
  }
  // The tabs that move among themselves are those of the last row, the projects with no session
  // (a project with sessions heads its own row): a third project, for the Side project's tab to
  // have a neighbour there, removed again once the drags are checked.
  const third = path.join(scratch, 'third-board')
  await page.locator('.sidebar-head').getByRole('button', { name: '+' }).click()
  await page.getByRole('dialog').getByLabel('Board repo folder').fill(third)
  await page.getByRole('dialog').getByLabel(/^Name/).fill('Third project')
  await page.getByRole('dialog').getByLabel('Board title').waitFor()
  await page.getByRole('dialog').getByRole('button', { name: 'Add project' }).click()
  await page.locator('.project-row', { hasText: 'Third project' }).waitFor()
  await until(async () => ((await page.locator('.tab.active').getAttribute('title').catch(() => '')) ?? '') === 'third-project:third-project')
  const lastRowTabs = page.locator('.tabbar .tab-row.projects .tab')
  const boardTabOrder = () => lastRowTabs.evaluateAll(els => els.map(el => el.getAttribute('title')))
  const allTabOrder = () => page.locator('.tabbar .tab').evaluateAll(els => els.map(el => el.getAttribute('title')))
  const boardTabsBefore = await boardTabOrder()
  const allTabsBefore = await allTabOrder()
  const windowsAtReorder = app.windows().length
  check(boardTabsBefore.length === 2 && allTabsBefore.length === 3, `two board tabs to reorder on the last row, the third heading its sessions' row (${allTabsBefore.join(', ')})`)
  const boardActive = await page.locator('.tab.active').getAttribute('title')
  const sideBox = await page.locator('.sidebar').boundingBox()
  await dragTab(lastRowTabs.last(), lastRowTabs.first(), { x: sideBox.x + sideBox.width / 2, y: sideBox.y + sideBox.height / 2 })
  check(JSON.stringify(await boardTabOrder()) === JSON.stringify(boardTabsBefore), 'a board tab dragged out of the bar onto the side panel goes back to its place')
  check(app.windows().length === windowsAtReorder, 'and opens no window')
  await dragTab(lastRowTabs.last(), lastRowTabs.first())
  const boardTabsAfter = [boardTabsBefore.at(-1), ...boardTabsBefore.slice(0, -1)]
  check(!!(await until(async () => JSON.stringify(await boardTabOrder()) === JSON.stringify(boardTabsAfter))), `dragging the last board tab onto the first puts it first (${(await boardTabOrder()).join(', ')})`)
  check(
    JSON.stringify(await allTabOrder()) === JSON.stringify([allTabsBefore[0], ...boardTabsAfter]),
    "and leaves the tab at the head of another project's row where it was",
  )
  check((await page.locator('.tab.active').getAttribute('title')) === boardActive, 'a drag of a board tab clicks nothing')
  await lastRowTabs.last().click()
  check((await page.locator('.tab.active').getAttribute('title')) === boardTabsAfter.at(-1), 'and a click on a tab still shows its board')
  // The third project goes again: its tab with it, and the Side project's board stays in front.
  await page.locator('.project[data-project="third-project"] .project-row').click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: /Remove from Corkboard/ }).click()
  await appDialogs().getByRole('button', { name: 'Remove project' }).click()
  check(
    !!(await until(async () => (await page.locator('.project-row').count()) === 2 && (await page.locator('.tabbar .tab[data-project="third-project"]').count()) === 0)) &&
      (await page.locator('.tab.active').getAttribute('title')) === 'side-project:side-project',
    'a project removed from Corkboard takes its tab out of the bar',
  )
  // The main board stays while it is the main one: its menu says why, and the app refuses.
  await page.locator('.project-row').first().click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: /Main board/ }).hover()
  const mainDelete = page.getByRole('menuitem', { name: /Delete board/ })
  const mainMove = page.getByRole('menuitem', { name: /Move to project/ })
  check(await mainDelete.isDisabled(), "the main board's Delete board… is disabled")
  check(await mainMove.isDisabled(), 'and so is its Move to project')
  check(await page.getByRole('menuitem', { name: /Move into board/ }).isDisabled(), 'and its Move into board…')
  check((await mainDelete.textContent()).includes('the main board'), `with a hint saying why (${await mainDelete.textContent()})`)
  await page.keyboard.press('Escape')
  const firstProject = await page.locator('.project').first().getAttribute('data-project')
  const keptMain = await page.evaluate(key => window.corkboard.boards.remove(key).then(() => 'deleted', e => e.message), `${firstProject}:${MAIN.path}`)
  check(keptMain.includes('main board') && existsSync(path.join(root, MAIN.path, 'board.json')), `and the app refuses to delete it (${keptMain})`)
  // Another main board, picked in the project settings: project.json names it, the row opens it.
  const pickMain = async title => {
    await openProjectSettings('project')
    await dialog.getByLabel('Main board').selectOption({ label: title })
    await dialog.getByRole('button', { name: 'Save' }).click()
  }
  const namedMain = () => existsSync(projectFile) && JSON.parse(readFileSync(projectFile, 'utf8')).board
  await pickMain(SPARE.title)
  check((await until(namedMain)) === SPARE.path, `picking ${SPARE.title} as the main board writes it to project.json`)
  await page.locator('.project-row').first().click()
  check(!!(await until(async () => ((await page.locator('.tab.active').getAttribute('title')) ?? '').endsWith(`:${SPARE.path}`))), 'and the project opens it')
  await page.locator('.tab.active .tab-close').click()
  await pickMain(MAIN.title)
  check((await until(async () => namedMain() === MAIN.path)) === true, `picking ${MAIN.title} again`)
  // ---- a top-level board moved into another board of its project, and back out ----
  const spareKey = `${mainProject}:${SPARE.path}`
  const spareInside = `${MAIN.path}/${SPARE.path}`
  const mainChildren = () => JSON.parse(readFileSync(path.join(root, MAIN.path, 'board.json'), 'utf8')).children ?? []
  await showMain()
  await openBoard(SPARE.title)
  await page.locator('.column[data-list="wants"] .column-head').click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Collapse list' }).click()
  await page.locator('.column.collapsed[data-list="wants"]').waitFor()
  await boardMenuOf(SPARE.title)
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Move into board…' }).hover()
  check(
    (await page.locator('.ctx-menu').getByRole('menuitem', { name: SPARE.title }).count()) === 0,
    'Move into board… offers the other boards of the project, not the board itself',
  )
  await itemNamed(MAIN.title).click()
  check((await page.getByRole('dialog').locator('h2').textContent()) === `Move “${SPARE.title}” into “${MAIN.title}”?`, 'and asks first')
  await page.getByRole('button', { name: 'Move board' }).click()
  check(
    await until(() => existsSync(path.join(root, spareInside, 'board.json')) && !existsSync(path.join(root, SPARE.path))),
    `${SPARE.title}'s folder moved under ${MAIN.title}'s (${spareInside})`,
  )
  check(cardFiles(path.join(root, spareInside, 'cards')).length === SPARE.files, `with its ${SPARE.files} cards`)
  // The parent's board.json is written after the folder is renamed, which is slow on Windows.
  check(
    !!(await until(() => JSON.stringify(mainChildren().at(-1)) === JSON.stringify({ board: SPARE.path }))),
    `at the end of ${MAIN.title}'s flow (${JSON.stringify(mainChildren())})`,
  )
  check(
    !!(await until(async () => (await page.locator('.tab.active').getAttribute('title')) === `${mainProject}:${spareInside}`)),
    'its tab follows it to its new key',
  )
  check(!!(await until(async () => (await page.locator('.column.collapsed[data-list="wants"]').count()) === 1)), 'with the list collapsed on it still collapsed')
  check((await page.locator('.board-crumbs .crumb', { hasText: MAIN.title }).count()) === 1, `and ${MAIN.title} in its breadcrumbs`)
  await page.locator('.column[data-list="maybe"] .card').first().click()
  await page.locator('.card-modal').waitFor()
  check((await page.locator('.card-modal .card-id').textContent()).trim() === `${SPARE.key}-1`, 'its cards still open, ids as they were')
  await closeCard()
  await showMain()
  check(
    !!(await until(async () => ((await page.locator('.kanban > .board-preview').last().textContent().catch(() => '')) ?? '').includes(SPARE.title))),
    `it shows last in ${MAIN.title}'s flow`,
  )
  check(!!(await until(() => execFileSync('git', ['log', '-5', '--format=%B'], { cwd: root }).toString().includes(`Move board ${SPARE.path} → ${spareInside}`), 12000)), 'the board repo commits it as a move')
  const moveRenames = execFileSync('git', ['show', '-M', '--name-status', '--format=', 'HEAD'], { cwd: root }).toString()
  check(moveRenames.includes(`R100\t${SPARE.path}/cards/${SPARE.key}-1.md\t${spareInside}/cards/${SPARE.key}-1.md`), 'its files renamed, not removed and added')
  await boardMenuOf(SPARE.title)
  check(
    await page.locator('.ctx-menu').getByRole('menuitem', { name: /Move into board/ }).hover().then(() => itemNamed(MAIN.title).isDisabled()),
    'the board it is in is not offered again',
  )
  await page.keyboard.press('Escape')
  await boardMenuOf(SPARE.title)
  await page.locator('.ctx-menu').getByRole('menuitem', { name: /Move out to the top level/ }).click()
  await page.getByRole('button', { name: 'Move board' }).click()
  check(
    await until(() => existsSync(path.join(root, SPARE.path, 'board.json')) && !existsSync(path.join(root, spareInside))),
    'Move out to the top level takes it back to the top of the repo',
  )
  check(!!(await until(() => !mainChildren().some(e => e.board === SPARE.path))), `and out of ${MAIN.title}'s flow (${JSON.stringify(mainChildren())})`)
  check(!!(await until(async () => (await page.locator('.tab.active').getAttribute('title')) === spareKey)), 'its tab back on its first key')
  check((await page.locator('.column.collapsed[data-list="wants"]').count()) === 1, 'the collapsed list still collapsed')
  await page.locator('.column.collapsed[data-list="wants"]').click()
  await page.locator('.tab.active .tab-close').click()

  await showMain()
  await boardMenuOf(SPARE.title)
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Move to project' }).hover()
  await page.getByRole('menuitem', { name: 'Side project' }).click()
  await page.getByRole('button', { name: 'Move board' }).click()
  const movedBoard = await until(() => existsSync(path.join(second, SPARE.path, 'board.json')) && !existsSync(path.join(root, SPARE.path)))
  check(movedBoard, `${SPARE.title} moved into the other project, folder and cards`)
  check(cardFiles(path.join(second, SPARE.path, 'cards')).length === SPARE.files, `with its ${SPARE.files} cards`)
  check((await page.locator('.tab[title^="side-project:"]').count()) === 1 && !!(await until(async () => (await page.locator('.tab.active').getAttribute('title')) === `side-project:${SPARE.path}`)), "the moved board opens in the receiving project's one tab")
  const secondLogHas = text => {
    try {
      return execFileSync('git', ['log', '--format=%B'], { cwd: second, stdio: 'pipe' }).toString().includes(text)
    } catch {
      return false // no commit yet
    }
  }
  check(!!(await until(() => secondLogHas(`Create board ${SPARE.path}`), 12000)), 'the other project commits the board it received')
  // Each project wears its own colours: the board in front decides, but a terminal keeps its own.
  const themedTerminal = page.locator(`.project[data-project="${mainProject}"] .session-row`).first()
  check((await themedTerminal.count()) === 1, 'the themed project lists a session under it')
  await themedTerminal.click()
  const themedId = await themedTerminal.getAttribute('data-session')
  // Read off its xterm whether it is in front or hidden behind a board: hidden, it keeps its colours.
  const terminalBg = () =>
    page.evaluate(id => {
      const scroller = document.querySelector(`.xterm-host[data-pty="${id}"] .xterm-scrollable-element`)
      return scroller ? getComputedStyle(scroller).backgroundColor : null
    }, themedId)
  const themedBg = await terminalBg()
  check(!!themedBg && themedBg !== 'rgb(16, 18, 22)', `the terminal wears its project's background (${themedBg})`)
  check(
    (await tabRow(mainProject).locator(`.agent-tab[data-session="${themedId}"]`).count()) === 1 && (await tabRow(mainProject).locator('.tab-head .theme-swatch').count()) === 1,
    "its tab is on its project's row of the tab bar, which starts with the project's swatch",
  )
  await toBoards()
  await page.locator('.tab', { hasText: SPARE.title }).click()
  check(!!(await until(async () => (await rootToken('--bg')) === '')), 'a board of a project with no theme shows the app colours')
  await sleep(300)
  check((await terminalBg()) === themedBg, `and the terminal keeps its project's (${await terminalBg()})`)
  await showMain()
  check((await page.locator('.tab .theme-swatch').count()) >= 1, 'tabs of a themed project carry its swatch')
  await page.locator('.tab', { hasText: SPARE.title }).click()
  await until(async () => (await rootToken('--bg')) === '')
  await sleep(400)
  await shot('14-projects')
  const fadesBefore = await fades()
  await showMain()
  check(!!(await until(async () => (await rootToken('--bg')) === '#1f1610')), 'back on the themed project, its colours return')
  check((await fades()) > fadesBefore, 'and fade in')
  // A click while the window fades reaches the page under the snapshot: slow the fade to be sure
  // it is still running when the click lands.
  const slow = await page.addStyleTag({ content: '::view-transition-group(root) { animation-duration: 3s }' })
  await page.locator('.tab', { hasText: SPARE.title }).click()
  await until(async () => (await rootToken('--bg')) === '')
  await shot('19b-theme-fading')
  const fading = () => page.evaluate(() => document.documentElement.getAnimations({ subtree: true }).some(a => a.effect?.pseudoElement?.startsWith('::view-transition')))
  check(await fading(), 'switching projects starts a crossfade')
  await showMain()
  check(!!(await until(async () => ((await page.locator('.tab.active').getAttribute('title')) ?? '').endsWith(`:${MAIN.path}`), 1000)), 'a click during the fade is not lost')
  await page.evaluate(el => el.remove(), slow)
  await until(async () => !(await fading()))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const fadesReduced = await fades()
  await page.locator('.tab', { hasText: SPARE.title }).click()
  await until(async () => (await rootToken('--bg')) === '')
  await showMain()
  check(!!(await until(async () => (await rootToken('--bg')) === '#1f1610')) && (await fades()) === fadesReduced, 'with reduced motion the colours swap without a fade')
  await page.emulateMedia({ reducedMotion: null })
  await page.locator('.tab', { hasText: SPARE.title }).locator('.tab-close').click()
  await page.locator('.project[data-project="side-project"] .project-row').click()
  await boardMenuOf(SPARE.title)
  await page.locator('.ctx-menu').getByRole('menuitem', { name: /Delete board/ }).click()
  const deleteButton = page.getByRole('dialog').getByRole('button', { name: 'Delete board' })
  check(await deleteButton.isDisabled(), 'deleting a board with cards waits for its name')
  await page.getByRole('dialog').getByLabel(/Type the board's name/).fill(SPARE.title)
  await deleteButton.click()
  check(await until(() => !existsSync(path.join(second, SPARE.path))), 'typing the name deletes the board and its cards')
  const deleted = await until(() => secondLogHas(`Delete board ${SPARE.path}`), 12000)
  check(!!deleted, 'and commits the deletion')
  // A board whose cards are all archived counts as empty: a plain confirm deletes it.
  const retired = path.join(second, 'retired')
  mkdirSync(path.join(retired, 'cards'), { recursive: true })
  writeFileSync(
    path.join(retired, 'cards/RET-1.md'),
    '---\nid: RET-1\ntitle: Old\nlist: todo\npos: 1024\ncreated: 2026-01-01T00:00:00.000Z\nupdated: 2026-01-01T00:00:00.000Z\narchived: true\n---\n',
  )
  writeFileSync(path.join(retired, 'board.json'), `${JSON.stringify({ key: 'RET', title: 'Retired', lists: [{ id: 'todo', title: 'To do' }] }, null, 2)}\n`)
  await page.locator('.project[data-project="side-project"] .project-row').click()
  await boardMenuOf('Retired')
  await page.locator('.ctx-menu').getByRole('menuitem', { name: /Delete board/ }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click()
  check(await until(() => !existsSync(retired)), 'a board with only archived cards deletes on a plain confirm')
  check((await page.locator('.toast.error').count()) === 0, 'without an error')

  // ---- a project in a window of its own: its tab dragged out, the same cards live in both ----
  await showMain()
  // The project's tab, and what heads its sessions' row in its place while the project has none
  // here: its name alone, a button to its board all the same.
  const mainTab = page.locator(`.tab[data-project="${mainProject}"]:not(.closed)`)
  const mainHead = page.locator(`.tabbar .tab.closed[data-project="${mainProject}"]`)
  const mainRow = page.locator(`.project[data-project="${mainProject}"] .project-row`)
  const mainName = await mainRow.locator('.project-name').textContent()
  const sideRow = page.locator('.project[data-project="side-project"] .project-row')
  const menuItem = (p, label) =>
    p.locator('.ctx-menu [role="menuitem"]').filter({ has: p.locator('.ctx-label', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) })
  const tabOut = app.waitForEvent('window')
  const tabBox = await mainTab.boundingBox()
  const stageBox = await page.locator('.workspace').boundingBox()
  await page.mouse.move(tabBox.x + tabBox.width / 2, tabBox.y + tabBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(tabBox.x + tabBox.width / 2, tabBox.y + tabBox.height / 2 + 10, { steps: 3 })
  await page.mouse.move(stageBox.x + stageBox.width / 2, stageBox.y + stageBox.height / 2, { steps: 15 })
  check((await page.locator('.workspace.drop-tab').count()) === 1, 'a project tab dragged over the main area shows a drop there gives it a window')
  await page.mouse.up()
  const projectWindow = await tabOut.then(w => w, () => null)
  check(!!projectWindow, 'dropped there, the project opens in a window of its own')
  projectWindow.on('pageerror', e => {
    console.log('PROJECT WINDOW ERROR', e.message)
    failures++
  })
  await projectWindow.locator('.board-pane').waitFor()
  check(!!(await until(async () => (await projectWindow.locator('.board-crumbs h2').textContent()) === MAIN.title)), 'on the board its tab showed')
  check(!!(await until(async () => (await mainTab.count()) === 0)), "its tab leaves the main window's bar")
  check(
    (await tabRow(mainProject).locator('.agent-tab').count()) > 0 &&
      (await tabRow(mainProject).locator('.tab-head .tab.closed.away').count()) === 1 &&
      (await mainHead.locator('.session-away').count()) === 1,
    "its sessions keep their row of the bar, headed by the project's name marked as in a window of its own",
  )
  check((await page.locator('.workspace.drop-tab').count()) === 0, 'and the drop hint goes')
  check((await mainRow.getAttribute('class')).includes('away'), 'its row in the side panel says it is in a window of its own')
  check(!!(await until(async () => (await projectWindow.title()) === mainName)), `the window is titled after the project (${await projectWindow.title()})`)
  check(
    !!(await until(async () => (await projectWindow.evaluate(() => document.documentElement.style.getPropertyValue('--bg'))) === '#1f1610')),
    "and wears the project's colours",
  )
  await projectWindow.screenshot({ path: path.join(shots, '24-project-window.png') })
  await projectWindow.locator('.status-bar .repo-box').waitFor()
  const windowEnd = await boardEnds(projectWindow, 'done')
  check(
    windowEnd.scrolls && windowEnd.last <= windowEnd.bar + 0.5 && windowEnd.bar < windowEnd.window,
    `in the project's window too, the board ends above its status bar (${JSON.stringify(windowEnd)})`,
  )
  // Its layout, changed here, is kept by the main window, which alone writes it: a list collapsed,
  // a preview's list folded again.
  const savedLayout = () => page.evaluate(() => JSON.parse(localStorage.getItem('corkboard.ui') ?? '{}'))
  const storyKey = `${mainProject}:${STORY.path}`
  await projectWindow.locator('.column[data-list="doing"] .column-head').click({ button: 'right' })
  await menuItem(projectWindow, 'Collapse list').click()
  check((await projectWindow.locator('.column.collapsed[data-list="doing"]').count()) === 1, "a list collapsed in the project's window")
  await projectWindow.locator(`.board-preview .preview-list[data-list="${STORY.folded}"] .preview-fold`).click()
  check(
    !!(await until(async () => (await projectWindow.locator(`.board-preview .preview-list.folded[data-list="${STORY.folded}"]`).count()) === 1)),
    'and a preview list folded there',
  )
  check(
    !!(await until(async () => {
      const saved = await savedLayout()
      return saved.collapsed?.[mainKey()]?.includes('doing') && saved.folds?.[storyKey]?.[STORY.folded] === true
    })),
    `are saved with the layout, through the main window (${JSON.stringify((await savedLayout()).collapsed?.[mainKey()])})`,
  )
  // A card moved in the project's window shows in the main window at once, and the reverse.
  await sideRow.click()
  await until(async () => (await page.locator('.tab.active').getAttribute('title')) === 'side-project:side-project')
  const traveller = projectWindow.locator('.column[data-list="todo"] .card').first()
  const travellerTitle = (await traveller.locator('.card-title').textContent()).trim()
  await traveller.click({ button: 'right' })
  await menuItem(projectWindow, 'Move to board').hover()
  await menuItem(projectWindow, 'Side project › Side project').hover()
  await menuItem(projectWindow, 'To do').last().click()
  const inSide = page.locator('.column[data-list="todo"] .card', { hasText: travellerTitle })
  check(!!(await until(async () => (await inSide.count()) === 1)), `a card moved to the other project from the project's window (${travellerTitle}) shows in the main window`)
  check(!!(await until(async () => (await projectWindow.locator('.card', { hasText: travellerTitle }).count()) === 0)), 'and leaves the window it was moved from')
  await inSide.click({ button: 'right' })
  await menuItem(page, 'Move to board').hover()
  await menuItem(page, `${mainName} › ${MAIN.title}`).hover()
  await menuItem(page, 'Next up').last().click()
  const backInMain = projectWindow.locator('.column[data-list="next"] .card', { hasText: travellerTitle })
  check(!!(await until(async () => (await backInMain.count()) === 1)), "moved back from the main window, it shows in the project's window")
  // A session brought to the front from the project's window (its Tackle, its Run) shows in the
  // main window, whether a board or a session was in front there.
  await newShell('side-project')
  const fromWindow = await until(() => page.locator('.agent-tab.active').getAttribute('data-session', { timeout: 1000 }).catch(() => null))
  await toBoards()
  await projectWindow.evaluate(id => window.corkboard.pty.show(id), fromWindow)
  check(
    !!(await until(async () => (await sessionInFront(page)) && (await page.locator('.agent-tab.active').getAttribute('data-session').catch(() => '')) === fromWindow)),
    "a session shown from the project's window comes to the front in the main window",
  )
  await page.locator(`.session-row[data-session="${fromWindow}"]`).click({ button: 'middle' })
  await appDialogs().getByRole('button', { name: 'Close terminal' }).click({ timeout: 1500 }).catch(() => {})
  await until(async () => (await page.locator(`.session-row[data-session="${fromWindow}"]`).count()) === 0)
  await sideRow.click()
  await until(async () => (await page.locator('.tab.active').getAttribute('title').catch(() => '')) === 'side-project:side-project')
  // A click on the project's row brings its window up; nothing opens in the main window.
  const focusedUrl = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.webContents.getURL() ?? '')
  await page.locator('.tab.active').click()
  const windowsOut = app.windows().length
  await mainRow.click()
  check(!!(await until(async () => (await focusedUrl()).includes('project='))), 'a click on its row brings its window to the front')
  check(app.windows().length === windowsOut && (await mainTab.count()) === 0, 'and opens nothing in the main window')
  // So does the first button of its sessions' row in the tab bar, its board still.
  await page.locator('.tab.active').click()
  await until(async () => !(await focusedUrl()).includes('project='))
  await mainHead.click()
  check(
    !!(await until(async () => (await focusedUrl()).includes('project='))) && app.windows().length === windowsOut && (await mainTab.count()) === 0,
    "a click on the first button of its row in the tab bar brings its window to the front too",
  )
  // Its menu's Archive… opens the project's archive in its window too, in the settings there.
  await mainRow.click({ button: 'right' })
  await menuItem(page, 'Archive…').click()
  const windowArchive = projectWindow.locator('.settings-window .set-nav [data-section="archive"][aria-current="page"]')
  check(!!(await until(async () => (await windowArchive.count()) === 1)), "the project's menu's Archive… opens its archive in its window, in the settings")
  check((await mainTab.count()) === 0 && (await page.locator('.settings-window').count()) === 0, 'and not in the main window')
  await projectWindow.locator('.settings-window').getByRole('button', { name: 'Cancel' }).click()
  check(!!(await until(async () => (await projectWindow.locator('.settings-window').count()) === 0)), 'whose Cancel closes it there')
  // The window goes to the map; its Back in the window gives the tab back on the map.
  await projectWindow.locator('.board-head .segmented').getByRole('tab', { name: 'Map' }).click()
  await projectWindow.locator('.react-flow').waitFor()
  await sleep(200)
  const closing = projectWindow.waitForEvent('close')
  await projectWindow.getByRole('button', { name: 'Back in the window' }).click()
  await closing
  check(!!(await until(async () => (await mainTab.count()) === 1 && (await mainTab.getAttribute('class')).includes('active'))), "the window's Back in the window brings its tab back, in front")
  check(!(await mainRow.getAttribute('class')).includes('away'), 'its row is no longer marked')
  check(!!(await until(async () => (await page.locator('.board-head .segmented [aria-selected="true"]').textContent()) === 'Map')), 'on the view the window was left on')
  await page.locator('.board-head .segmented').getByRole('tab', { name: 'Board' }).click()
  check(!!(await until(async () => (await page.locator('.column[data-list="next"] .card', { hasText: travellerTitle }).count()) === 1)), 'the main window kept up with the cards moved meanwhile')
  check(
    (await page.locator('.column.collapsed[data-list="doing"]').count()) === 1 &&
      (await page.locator(`.board-preview .preview-list.folded[data-list="${STORY.folded}"]`).count()) === 1,
    "and the tab back shows the list collapsed and the preview's list folded in the project's window",
  )
  await page.locator('.column.collapsed[data-list="doing"]').click()
  await page.locator(`.board-preview .preview-list[data-list="${STORY.folded}"] .preview-fold`).click()
  check(
    !!(await until(async () => {
      const saved = await savedLayout()
      return !saved.collapsed?.[mainKey()]?.includes('doing') && saved.folds?.[storyKey]?.[STORY.folded] === false
    })),
    'undone in the main window, both are saved undone',
  )
  // The tab's own button, then its row's menu, which brings it back.
  const buttonOut = app.waitForEvent('window')
  await mainTab.hover()
  await mainTab.locator('.tab-popout').click()
  const fromButton = await buttonOut.then(w => w, () => null)
  check(!!fromButton && !!(await until(async () => (await mainTab.count()) === 0)), "the tab's window button pops the project out")
  await fromButton.locator('.board-pane').waitFor()
  await mainRow.click({ button: 'right' })
  await menuItem(page, 'Back in the window').click()
  check(!!(await until(async () => (await mainTab.count()) === 1)), "its row's Back in the window brings it back")
  // The tab's menu, then the window closed by its own close button: that too brings it back.
  await mainTab.click({ button: 'right' })
  const menuOut = app.waitForEvent('window')
  await menuItem(page, 'Open in its own window').click()
  const fromMenu = await menuOut.then(w => w, () => null)
  check(!!fromMenu && !!(await until(async () => (await mainTab.count()) === 0)), "the tab's menu pops the project out")
  await fromMenu.locator('.board-pane').waitFor()
  await fromMenu.close()
  check(!!(await until(async () => (await mainTab.count()) === 1)), 'and closing its window brings it back')
  await showMain()

  // ---- archive a board, and the project's archive in its settings: open read-only, restore each kind ----
  const qaDir = path.join(second, 'qa')
  mkdirSync(path.join(qaDir, 'cards'), { recursive: true })
  writeFileSync(path.join(qaDir, 'cards/QA-1.md'), '---\nid: QA-1\ntitle: Smoke test\nlist: todo\npos: 1024\n---\n')
  writeFileSync(path.join(qaDir, 'cards/QA-2.md'), '---\nid: QA-2\ntitle: Old check\nlist: todo\npos: 2048\nupdated: 2026-01-02T00:00:00.000Z\narchived: true\n---\n')
  writeFileSync(path.join(qaDir, 'cards/QA-3.md'), '---\nid: QA-3\ntitle: Last sprint\nlist: old\npos: 1024\n---\n')
  writeFileSync(
    path.join(qaDir, 'board.json'),
    `${JSON.stringify({ key: 'QA', title: 'QA', lists: [{ id: 'todo', title: 'To do' }, { id: 'old', title: 'Old sprint', archived: true }] }, null, 2)}\n`,
  )
  check((await page.locator('.archive-entry').count()) === 0, 'the side panel has no Archive row: the archive is in the settings')
  const archiveDialog = page.locator('.settings-window')
  const archiveSection = kind => archiveDialog.locator(`.archive-section[data-kind="${kind}"]`)
  // What the section counts, its three kinds together.
  const archiveCountIs = n =>
    until(async () => {
      const counts = await archiveDialog.locator('.archive-section .tree-count').allTextContents()
      return counts.length === 3 && counts.reduce((sum, c) => sum + Number(c), 0) === n
    })
  /** The side project's archive, from its menu in the side panel. */
  const openArchive = async () => {
    await sideRow.click({ button: 'right' })
    await menuItem(page, 'Archive…').click()
    await archiveDialog.locator('.set-nav [data-section="archive"][aria-current="page"]').waitFor()
  }
  const closeArchive = async () => {
    await archiveDialog.getByRole('button', { name: 'Cancel' }).click()
    await until(async () => (await archiveDialog.count()) === 0)
  }
  await openArchive()
  check((await archiveDialog.locator('.set-head h2').textContent()) === 'Archive', "the project's menu's Archive… opens Settings › Project › Archive")
  check(!!(await archiveCountIs(2)), 'which counts its archived things: a list and a card')
  await closeArchive()
  await sideRow.click({ button: 'right' })
  check(((await menuItem(page, 'Archive…').textContent()) ?? '').includes('2 archived'), "the menu's Archive… says how much is archived")
  await page.keyboard.press('Escape')
  await sideRow.click()
  await boardMenuOf('QA')
  await page.locator('.ctx-menu').getByRole('menuitem', { name: /Archive board/ }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Archive board' }).click()
  const qaMeta = () => JSON.parse(readFileSync(path.join(qaDir, 'board.json'), 'utf8'))
  check(!!(await until(() => qaMeta().archived === true)), 'Archive board… writes archived: true in its board.json')
  await sideRow.click()
  await until(async () => (await page.locator('.tab.active').getAttribute('title')) === 'side-project:side-project')
  await page.locator('.board-head .boards-button').click()
  check(!!(await until(async () => (await itemNamed('QA').count()) === 0)), "the board leaves the Boards menu")
  await page.keyboard.press('Escape')
  check((await page.locator('.tab[title="side-project:qa"]').count()) === 0, 'and its tab closes')
  check(existsSync(path.join(qaDir, 'cards/QA-1.md')), 'its folder and cards stay')
  check((await page.locator('.project[data-project="side-project"] .archived-row').count()) === 0, 'no Archived boards row in the side panel')
  await openArchive()
  check(!!(await archiveCountIs(1)), 'the count is the board alone: what was archived in it goes with it')
  const qaRow = archiveSection('boards').locator('.archive-row[data-board="side-project:qa"]')
  const qaRowText = (await qaRow.textContent()) ?? ''
  check(qaRowText.includes('QA') && qaRowText.includes('1 archived list') && qaRowText.includes('1 archived card'), 'the board is listed, with the archived list and card inside it')
  check((await archiveSection('lists').locator('.archive-row').count()) === 0, 'which are not listed on their own')
  await shot('14a-archive-section')
  await qaRow.getByRole('button', { name: 'Open read-only' }).click()
  check(!!(await until(async () => (await archiveDialog.count()) === 0)), 'Open read-only closes the settings')
  check(!!(await until(async () => ((await page.locator('.tab.active').getAttribute('title')) ?? '') === 'side-project:qa')), 'and opens it')
  const qaPane = page.locator('.board-pane')
  check((await qaPane.getByRole('tab', { name: 'Table' }).getAttribute('aria-selected')) === 'true', 'in the table view')
  check(await qaPane.getByRole('tab', { name: 'Board' }).isDisabled(), 'the only view it has')
  check(await qaPane.getByLabel('Show archived').isChecked(), 'with Show archived on')
  check((await qaPane.locator('tbody tr').count()) === 3, 'every card of it shown, the archived one too')
  check(((await qaPane.locator('.archived-banner').textContent()) ?? '').includes('Archived'), 'under an Archived banner')
  await shot('14b-archived-board')
  await qaPane.locator('.board-crumbs').getByRole('button', { name: 'Archive' }).click()
  check(
    !!(await until(async () => (await archiveDialog.locator('.set-nav [data-section="archive"][aria-current="page"]').count()) === 1)),
    "its Archive crumb opens the project's archive in the settings",
  )
  await closeArchive()
  // The archive is no stop in the history: back from the board goes to the board before it.
  const activeTitle = () => page.locator('.tab.active').getAttribute('title')
  await mouseNav(3)
  check(
    !!(await until(async () => (await activeTitle()) === 'side-project:side-project')),
    `mouse 4 on the archived board goes back to the board before it (${await activeTitle()})`,
  )
  // Nothing moves onto it: another board's card menu leaves it out.
  await showMain()
  await page.locator('.card').first().click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Move to board' }).hover()
  const moveTargets = await page.locator('.ctx-menu [role="menuitem"]').allTextContents()
  check(!moveTargets.some(t => /›\s*QA\b/.test(t)), 'Move to board leaves the archived board out')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await openArchive()
  await qaRow.getByRole('button', { name: 'Restore' }).click()
  check(!!(await until(() => !('archived' in qaMeta()))), 'Restore takes archived out of board.json')
  check(!!(await until(async () => (await qaRow.count()) === 0)), 'the board leaves the archive')
  const oldRow = archiveSection('lists').locator('.archive-row[data-list="side-project:qa#old"]')
  const qa2Row = archiveSection('cards').locator('.archive-row[data-card="QA-2"]')
  check(!!(await until(async () => (await oldRow.count()) === 1 && (await qa2Row.count()) === 1)), 'and what was archived inside it is listed on its own')
  check(readFileSync(path.join(qaDir, 'cards/QA-2.md'), 'utf8').includes('archived: true'), 'its archived card still archived')
  const oldText = (await oldRow.textContent()) ?? ''
  check(oldText.includes('Old sprint') && oldText.includes('On QA') && oldText.includes('1 card'), 'a list names its board and its card count')
  check(((await qa2Row.textContent()) ?? '').includes('Was in QA › To do'), 'a card names where it was')
  check(!!(await archiveCountIs(2)), 'the count follows')
  // Archived elsewhere (here, a session writing the file): the section shows it as it happens.
  writeFileSync(path.join(qaDir, 'cards/QA-1.md'), '---\nid: QA-1\ntitle: Smoke test\nlist: todo\npos: 1024\nupdated: 2026-01-03T00:00:00.000Z\narchived: true\n---\n')
  check(!!(await until(async () => (await archiveSection('cards').locator('.archive-row[data-card="QA-1"]').count()) === 1)), 'a card archived on disk shows in the open section')
  check(!!(await archiveCountIs(3)), 'and in the count')
  await oldRow.getByRole('button', { name: 'Restore' }).click()
  check(!!(await until(() => !qaMeta().lists.some(l => l.archived))), "a list's Restore takes archived out of its board.json")
  check(!!(await until(async () => (await oldRow.count()) === 0)), 'and the list leaves the section')
  await qa2Row.getByRole('button', { name: 'Restore' }).click()
  check(!!(await until(() => !readFileSync(path.join(qaDir, 'cards/QA-2.md'), 'utf8').includes('archived:'))), "a card's Restore takes archived out of its file")
  check(!!(await until(async () => (await qa2Row.count()) === 0)), 'and the card leaves the section')
  check(!!(await archiveCountIs(1)), 'the count is down to the card archived on disk')
  await closeArchive()
  // Search's Show the archive opens the same section.
  await page.keyboard.press('Control+K')
  await page.keyboard.type('show the archive')
  const archiveAction = page.locator('[role="option"][aria-selected="true"]')
  check(
    !!(await until(async () => ((await archiveAction.textContent().catch(() => '')) ?? '').includes('Show the archive'))),
    'search offers Show the archive',
  )
  await page.keyboard.press('Enter')
  check(
    !!(await until(async () => (await archiveDialog.locator('.set-nav [data-section="archive"][aria-current="page"]').count()) === 1)),
    "search's Show the archive opens the archive in the settings",
  )
  await closeArchive()
  await sideRow.click()
  await openBoard('QA')
  check((await page.locator('.board-crumbs h2').textContent()) === 'QA', "the board is back in the project's Boards menu")

  // ---- work mode: a project whose code repo never sees a card id ----
  await page.locator('.sidebar-head').getByRole('button', { name: '+' }).click()
  await page.getByRole('dialog').getByLabel('Board repo folder').fill(workRoot)
  await page.getByRole('dialog').getByLabel(/^Name/).fill(WORK.project)
  await sleep(500)
  check((await page.getByRole('dialog').getByLabel('Board title').count()) === 0, 'a repo that has boards is added without asking for one')
  await page.getByRole('dialog').getByRole('button', { name: 'Add project' }).click()
  const workRow = page.locator('.project-row', { hasText: WORK.project })
  await workRow.waitFor()
  const openWorkSettings = async () => {
    await workRow.click({ button: 'right' })
    await page.locator('.ctx-menu').getByRole('menuitem', { name: /Project settings…/ }).click()
    await settingsSection('work')
  }
  await openWorkSettings()
  check(await dialog.getByLabel('Work mode').isChecked(), 'the project settings show work mode on, read from project.json')
  const projectAccount = dialog.locator('.account-line[data-account="project"]')
  check(!!(await until(async () => (await projectAccount.textContent()).includes('work account: Not signed in'))), `and that its sessions run under the work account, not signed in yet (${await projectAccount.textContent()})`)
  check((await dialog.locator('.key-hint').count()) === 0, `and no prefix warning: ${WORK.key} is not the prefix of its Jira keys`)
  check((await dialog.getByLabel('Jira ticket URL').inputValue()) === WORK.ticketUrl, 'and the Jira ticket URL, under work mode')
  await shot('20-work-settings')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  // A new work board named after the Jira project would share its prefix: the key field says so.
  const jiraProject = KEYED.jira.split('-')[0]
  await workRow.click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'New board…' }).click()
  const keyHint = dialog.locator('.key-hint')
  check((await keyHint.textContent()).includes("differs from the Jira project's"), 'a new board of a work project asks for a prefix other than the Jira project\'s')
  await dialog.getByLabel('Title').fill(jiraProject)
  check((await dialog.getByLabel('Card key').inputValue()) === jiraProject, `a board titled ${jiraProject} would take ${jiraProject}`)
  check((await keyHint.textContent()).includes(`${jiraProject} is the prefix of this project's Jira keys too`), 'and the hint says it is the Jira project\'s')
  await keyHint.getByRole('button', { name: `Use ${jiraProject}B` }).click()
  check((await dialog.getByLabel('Card key').inputValue()) === `${jiraProject}B`, 'its button puts a prefix of its own in the key field')
  check(!(await keyHint.textContent()).includes('is the prefix of'), 'and the warning goes')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await workRow.click()
  const keyedCard = page.locator(`.card[data-card="${KEYED.id}"]`)
  await keyedCard.click()
  await page.locator('.card-modal').waitFor()
  check((await page.locator('.card-modal .jira-input').inputValue()) === KEYED.jira, 'the card modal shows the card its Jira key')
  check((await page.locator('.card-modal .cm-head .cm-jira').textContent()) === KEYED.jira, 'in its header too, beside the id')
  check((await until(async () => (await page.locator('.card-modal .commits li').count()) === 1)) === true, `${KEYED.id} lists the code repo's commit that names ${KEYED.jira} (no Card: trailer)`)
  check((await page.locator('.card-modal .commits .subject').textContent()).includes('Fix the login form on Safari'), 'the right commit')
  await shot('21-work-drawer')
  // The card's Jira issue opens from the card modal and from its menu, at the project's ticket URL.
  const keyedTicket = WORK.ticketUrl.replace('<ticket>', KEYED.jira)
  await page.locator('.card-modal .field-row').getByRole('button', { name: 'Open', exact: true }).click()
  check(!!(await until(() => openedUrls().includes(keyedTicket))), `the card's Open button opens ${keyedTicket}`)
  const urlsBeforeMenu = openedUrls().length
  await page.locator('.card-modal').getByRole('button', { name: 'Card menu' }).click()
  await page.locator('.ctx-menu').getByRole('menuitem', { name: /Open Jira ticket/ }).click()
  check(!!(await until(() => openedUrls().length > urlsBeforeMenu && openedUrls().at(-1) === keyedTicket)), 'and so does the card menu\'s Open Jira ticket')
  // Tackled in a worktree: the branch is the key as written, the prompt names the key, no card id
  // but in the card's file path.
  const callsBeforeWork = sessionCalls().length
  // The work account isn't signed in yet: the tackle offers the sign-in and starts nothing.
  await tackleIn('In a terminal, in a worktree')
  const signInDialog = page.getByRole('dialog').filter({ hasText: 'Sign in to the work Claude account?' })
  check(!!(await until(async () => (await signInDialog.count()) === 1)), 'a work tackle under a signed-out work account offers the sign-in')
  check(sessionCalls().length === callsBeforeWork, 'and starts no session that would stop at a login screen')
  await signInDialog.getByRole('button', { name: 'Sign in' }).click()
  check(!!(await until(() => existsSync(path.join(workClaudeDir, 'signed-in')), 15000)), 'Sign in runs claude auth login for the work folder, in a terminal tab')
  check(authCalls().some(c => c.startsWith('auth\0login')), 'through the stand-in')
  await backToBoard()
  await tackleIn('In a terminal, in a worktree')
  const keyedCall = await until(() => sessionCalls()[callsBeforeWork], 15000)
  const keyedArgs = keyedCall.split('\0')
  check(keyedArgs[keyedArgs.indexOf('-w') + 1] === KEYED.jira, `the worktree is named ${KEYED.jira}, the key in its own case (got ${keyedArgs[keyedArgs.indexOf('-w') + 1]})`)
  check(keyedArgs.includes('--plugin-dir'), "a work project's session gets the mod too")
  check((sessionEnvs()[callsBeforeWork] ?? {}).CORKBOARD_WORK === '1', 'and an environment saying it is a work one')
  check((sessionEnvs()[callsBeforeWork] ?? {}).CLAUDE_CONFIG_DIR === workClaudeDir, `it runs under the work account (${(sessionEnvs()[callsBeforeWork] ?? {}).CLAUDE_CONFIG_DIR})`)
  const keyedPrompt = keyedArgs.at(-2) ?? ''
  check(keyedPrompt.startsWith(`Tackle ${KEYED.jira} from the task board: ${KEYED.title}`), 'the prompt opens with the Jira key')
  check(keyedPrompt.includes(`Name the Jira key ${KEYED.jira} in every commit message`) && keyedPrompt.includes('Never write a card id of the task board'), 'and carries the work-mode rule')
  const workIds = text => text.replace(path.join(workRoot, WORK.path, 'cards', `${KEYED.id}.md`), '').replace(path.join(workRoot, WORK.path, 'cards', `${UNKEYED.id}.md`), '').match(new RegExp(`\\b${WORK.key}-\\d+\\b`, 'g')) ?? []
  check(workIds(keyedPrompt).length === 0, `no card id in the prompt but in the file path (${workIds(keyedPrompt).join(' ') || 'none'})`)
  check(!keyedPrompt.includes('Put a `Card:') && keyedPrompt.includes('asks for `Card:` trailers: put none'), 'and asks for no Card: trailer, overriding the CLAUDE.md that does')
  // A shell opened on the work board is the work account's too, so a `claude` typed there matches.
  if (process.platform !== 'win32') {
    await newShell(await page.locator('.project', { has: workRow }).getAttribute('data-project'))
    await sleep(1500)
    await page.keyboard.type('echo "cfg=$CLAUDE_CONFIG_DIR"\n')
    const workShell = await until(async () => (await page.locator('.xterm-rows').allTextContents()).some(t => t.includes(`cfg=${workClaudeDir}`)), 10000)
    check(workShell, "a work board's shell tab runs under the work account")
  }
  // Without a key: the session asks for one; the worktree is named after the title.
  await backToBoard()
  const unkeyedCard = page.locator(`.card[data-card="${UNKEYED.id}"]`)
  await closeCard()
  await unkeyedCard.click()
  check((await page.locator('.card-modal .jira-input').inputValue()) === '', 'a card without a key shows an empty Jira field')
  check((await page.locator('.card-modal .field-row').getByRole('button', { name: 'Open', exact: true }).count()) === 0, 'and no Open button')
  await tackleIn('In a terminal, in a worktree')
  const unkeyedCall = await until(() => sessionCalls()[callsBeforeWork + 1], 15000)
  const unkeyedArgs = unkeyedCall.split('\0')
  check(unkeyedArgs[unkeyedArgs.indexOf('-w') + 1] === UNKEYED.worktree, `a card with no key gets a worktree named after its title (got ${unkeyedArgs[unkeyedArgs.indexOf('-w') + 1]})`)
  const unkeyedPrompt = unkeyedArgs.at(-2) ?? ''
  check(unkeyedPrompt.startsWith(`Tackle this card from the task board: ${UNKEYED.title}`) && unkeyedPrompt.includes('ask me for it before your first commit'), 'its prompt opens with the title and asks for the key')
  check(workIds(unkeyedPrompt).length === 0, 'with no card id but in the file path')
  // The copy menu: the Jira key in place of the trailer, Markdown without the id.
  await backToBoard()
  await closeCard()
  await keyedCard.click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Copy' }).hover()
  await page.getByRole('menuitem', { name: /Jira key/ }).waitFor()
  check((await page.getByRole('menuitem', { name: /Commit trailer/ }).count()) === 0, 'a work card offers its Jira key to copy, and no Commit trailer')
  await page.getByRole('menuitem', { name: /Markdown/ }).click()
  check((await app.evaluate(({ clipboard }) => clipboard.readText())) === `[${KEYED.jira}] ${KEYED.title}`, 'Copy › Markdown names the Jira key, not the card id')
  await keyedCard.click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Copy' }).hover()
  await page.getByRole('menuitem', { name: /Jira key/ }).click()
  check((await app.evaluate(({ clipboard }) => clipboard.readText())) === KEYED.jira, 'Copy › Jira key puts the key on the clipboard')
  // Typing a key into the card modal writes it to the card, upper case.
  await unkeyedCard.click()
  await page.locator('.card-modal .jira-input').fill('spdi-77')
  await page.locator('.card-modal .jira-input').press('Enter')
  check(await until(() => readFileSync(path.join(workRoot, WORK.path, 'cards', `${UNKEYED.id}.md`), 'utf8').includes('jira: SPDI-77')), 'a key typed in the card modal lands in the card file, upper case')
  // Work mode off from the settings: project.json goes and the trailer comes back.
  await openWorkSettings()
  check(!!(await until(async () => (await projectAccount.textContent()).includes('work account: work@example.com (team)'))), `signed in, the project settings name the work account (${await projectAccount.textContent()})`)
  await dialog.getByLabel('Work mode').uncheck()
  check((await dialog.getByLabel('Jira ticket URL').count()) === 0, 'unticking work mode hides the Jira ticket URL')
  await dialog.getByRole('button', { name: 'Save' }).click()
  const workSettings = () => (existsSync(path.join(workRoot, 'project.json')) ? JSON.parse(readFileSync(path.join(workRoot, 'project.json'), 'utf8')) : {})
  check(await until(() => !workSettings().work && workSettings().ticketUrl === WORK.ticketUrl), 'unticking work mode takes it out of project.json, and keeps the ticket URL for later')
  // The line may sit in a commit with the tackles' moves: the body is read too.
  const workLogHas = text => execFileSync('git', ['log', '--format=%B', '-5'], { cwd: workRoot, stdio: 'pipe' }).toString().includes(text)
  check(!!(await until(() => workLogHas('Turn work mode off'), 12000)), 'and the board repo commits the change by name')
  await closeCard()
  await keyedCard.click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Copy' }).hover()
  await page.getByRole('menuitem', { name: /Commit trailer/ }).waitFor()
  check((await page.getByRole('menuitem', { name: /Jira key/ }).count()) === 0, 'a personal card offers the Commit trailer again')
  check((await page.locator('.ctx-menu').getByRole('menuitem', { name: /Open Jira ticket/ }).count()) === 0, 'and no Open Jira ticket outside work mode')
  await page.keyboard.press('Escape')
  await openWorkSettings()
  await dialog.getByLabel('Work mode').check()
  await dialog.getByRole('button', { name: 'Save' }).click()
  check(await until(() => existsSync(path.join(workRoot, 'project.json')) && JSON.parse(readFileSync(path.join(workRoot, 'project.json'), 'utf8')).work === true), 'ticking it writes project.json back')

  // ---- search everywhere: Ctrl+K over every project's cards, boards, sessions and actions ----
  const searchBox = page.getByRole('dialog', { name: 'Search everywhere' })
  const searchInput = searchBox.getByRole('combobox')
  const searchFor = async text => {
    await searchInput.fill(text)
    // The results follow the field, and the cards come with the index, read when it opens.
    await sleep(150)
  }
  const selectedResult = () => searchBox.locator('[role="option"][aria-selected="true"]')
  const workId = await page.locator('.project', { hasText: WORK.project }).first().getAttribute('data-project')
  await showMain()
  await page.keyboard.press('Control+K')
  check(!!(await until(async () => (await searchBox.count()) === 1)), 'Ctrl+K opens search everywhere')
  check(await searchInput.evaluate(el => el === document.activeElement), 'with its field focused')
  await page.keyboard.press('Escape')
  check(!!(await until(async () => (await searchBox.count()) === 0)), 'Escape closes it')
  await page.locator('.sidebar .search-field').click()
  check(!!(await until(async () => (await searchBox.count()) === 1)), "the side panel's search field opens it too")
  const groupsBefore = await until(async () => {
    const titles = await searchBox.locator('.search-group-title').allTextContents()
    return titles.includes('Cards') && titles
  })
  check(!!groupsBefore && groupsBefore.includes('Boards') && groupsBefore.includes('Actions'), `before anything is typed it lists recent cards, boards and actions (${groupsBefore})`)
  // A card of the other project, by its Jira key: its project's tab comes to the front, on its board, the card open.
  await searchFor(KEYED.jira)
  check(!!(await until(async () => ((await selectedResult().textContent().catch(() => '')) ?? '').includes(KEYED.title))), `typing ${KEYED.jira} puts ${KEYED.id}, of ${WORK.project}, first`)
  check(((await selectedResult().locator('.search-where').textContent()) ?? '').startsWith(`${WORK.project} › ${WORK.title} › `), `and says where it is (${await selectedResult().locator('.search-where').textContent()})`)
  await page.keyboard.press('Enter')
  check(!!(await until(async () => (await page.locator('.tab.active').getAttribute('title').catch(() => '')) === `${workId}:${WORK.path}`)), "Enter brings the card's project tab to the front, on its board")
  check(!!(await until(async () => ((await page.locator('.card-modal .card-id').textContent().catch(() => '')) ?? '').trim() === KEYED.id)), 'with the card open')
  check((await searchBox.count()) === 0, 'and the search closed')
  await closeCard()
  // A card by its id's start; archived cards only when asked.
  await page.keyboard.press('Control+K')
  await searchFor('MB-20')
  await shot('21b-search-everywhere')
  const cardIds = await searchBox.locator('.search-cards [role="option"] .search-id').allTextContents()
  check(cardIds.length > 0 && cardIds.every(id => id.startsWith('MB-20')), `an id's start finds those ids first (${cardIds.join(', ')})`)
  await searchFor('is:archived')
  const archivedRows = searchBox.locator('.search-cards [role="option"]')
  check((await archivedRows.count()) > 0 && (await archivedRows.count()) === (await searchBox.locator('.search-cards [role="option"].archived').count()), 'is:archived lists archived cards, and only those')
  // A board, by its title.
  await searchFor(FACTIONS.title)
  const boardResult = searchBox.locator('.search-boards [role="option"]').first()
  check(((await boardResult.textContent()) ?? '').includes(FACTIONS.title), `${FACTIONS.title} is found among the boards`)
  check(((await boardResult.locator('.search-where').textContent()) ?? '').endsWith(`› ${MAIN.title} › ${STORY.title}`), `under the boards that hold it (${await boardResult.locator('.search-where').textContent()})`)
  await boardResult.click()
  check(!!(await until(async () => (await page.locator('.board-crumbs h2').textContent().catch(() => '')) === FACTIONS.title)), 'a click on it opens the board')
  // An action: the board in front shown as a map.
  await page.keyboard.press('Control+K')
  await searchFor('show map')
  check(((await selectedResult().textContent()) ?? '').includes('Show the map'), 'an action is found by its words')
  await page.keyboard.press('Enter')
  check(!!(await until(async () => (await page.getByRole('tab', { name: 'Map', exact: true }).getAttribute('aria-selected')) === 'true')), 'and Enter does it: the board shows its map')
  await page.getByRole('tab', { name: 'Board', exact: true }).click()
  // A settings section, by its name.
  await page.keyboard.press('Control+K')
  await searchFor('settings agents')
  await page.keyboard.press('Enter')
  check(!!(await until(async () => (await settingsHeading().catch(() => '')) === 'Agents')), 'Corkboard settings › Agents opens the settings on that section')
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await until(async () => (await appDialogs().count()) === 0)
  // A session, of the other project: the arrows move down to it, Enter brings it to the front.
  await newShell(workId)
  await page.locator('.session-view').waitFor()
  const searchShell = await page.locator('.session-row.active').getAttribute('data-session')
  await toBoards()
  const focusAfter = await page.evaluate(() => {
    const el = document.activeElement
    return el?.closest('.session-view') ? `${el.tagName}.${el.className} in the session view` : (el?.tagName ?? 'none')
  })
  check(!focusAfter.includes('session view'), `back on the board, the terminal behind it has let go of the keyboard (${focusAfter})`)
  await page.keyboard.press('Control+K')
  // Its title, and its project's name to narrow them down.
  await searchFor(`shell ${WORK.project.split(' ')[0]}`)
  const sessionResults = searchBox.locator('.search-sessions [role="option"]')
  check(!!(await until(async () => (await sessionResults.count()) > 0)), 'a session is found by its title')
  const sessionOptionId = `search-session-${searchShell}`
  const sessionWhere = await searchBox.locator(`[id="${sessionOptionId}"] .search-where`).textContent({ timeout: 3000 }).catch(() => 'not found')
  check(sessionWhere.startsWith(`${WORK.project} · `), `the shell just opened among them, its project named (${sessionWhere})`)
  const allResults = await searchBox.locator('[role="option"]').evaluateAll(els => els.map(el => el.id))
  for (let i = 0; i < allResults.indexOf(sessionOptionId); i++) await page.keyboard.press('ArrowDown')
  check((await selectedResult().getAttribute('id')) === sessionOptionId, 'the down arrow moves to it')
  await page.keyboard.press('Enter')
  check(
    !!(await until(async () => (await page.locator('.session-row.active').getAttribute('data-session').catch(() => '')) === searchShell && (await page.locator('.session-view').isVisible()))) &&
      (await sessionInFront(page)) &&
      (await page.locator('.agent-tab.active').getAttribute('data-session')) === searchShell,
    'Enter brings the session to the front, its tab lit',
  )
  // A terminal keeps Ctrl+K for its shell.
  await page.locator('.session-view .xterm >> visible=true').first().click()
  await page.keyboard.press('Control+K')
  await sleep(200)
  check((await searchBox.count()) === 0, "Ctrl+K in a terminal stays the terminal's")
  await page.locator(`.session-row[data-session="${searchShell}"]`).click({ button: 'right' })
  await page.locator('.ctx-menu').getByRole('menuitem', { name: 'End the session' }).click()
  // Asked first only while something runs in it.
  await page.getByRole('dialog').getByRole('button', { name: 'Close terminal' }).click({ timeout: 1500 }).catch(() => {})
  await until(async () => (await page.locator(`.session-row[data-session="${searchShell}"]`).count()) === 0)
  await backToBoard()

  // ---- the side panel's order: a project among the projects ----
  const savedOrder = () => JSON.parse(readFileSync(path.join(scratch, 'profile', 'config.json'), 'utf8')).order ?? {}
  // Drags a row by its ⣿ handle to just above another row (the dragged block's middle then lies
  // above every other one, so it lands first).
  const dragByHandle = async (from, to) => {
    await from.hover()
    const hb = await from.locator('.drag-handle').first().boundingBox()
    const tb = await to.boundingBox()
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2)
    await page.mouse.down()
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2 - 8, { steps: 3 })
    await page.mouse.move(tb.x + tb.width / 2, tb.y - 6, { steps: 15 })
    await page.mouse.up()
    // dnd-kit swallows clicks for 50 ms after a drop (the one a drop would otherwise make).
    await sleep(150)
  }
  check((await page.locator('.project-row').first().locator('.drag-handle').evaluate(el => getComputedStyle(el).visibility)) === 'hidden', 'a row hides its ⣿ handle until hovered')
  const tabBeforeDrag = await page.locator('.tab.active').getAttribute('title')
  const projectIds = () => page.locator('.project').evaluateAll(els => els.map(el => el.dataset.project))
  const idsBefore = await projectIds()
  const lastProject = idsBefore.at(-1)
  await dragByHandle(page.locator('.project-row').last(), page.locator('.project-row').first())
  check(!!(await until(async () => (await projectIds())[0] === lastProject)), `dragging the project ${lastProject} puts it first (${(await projectIds()).join(', ')})`)
  check(!!(await until(() => savedOrder().projects?.[0] === lastProject)), `the project order is saved too (${JSON.stringify(savedOrder().projects)})`)
  check((await page.locator('.tab.active').getAttribute('title')) === tabBeforeDrag, 'a drag opens nothing')
  rememberedOrder = { projects: await projectIds() }

  // ---- the side panel folds to a rail of project marks ----
  const projectNames = await page.locator('.project-name').allTextContents()
  await page.locator('.sidebar-head').getByRole('button', { name: 'Collapse the side panel' }).click()
  check(!!(await until(async () => (await page.locator('.sidebar.rail').count()) === 1)), "the header's button folds the side panel to a rail")
  const railIds = () => page.locator('.rail-mark').evaluateAll(els => els.map(el => el.dataset.project))
  check(JSON.stringify(await railIds()) === JSON.stringify(rememberedOrder.projects), `with a mark per project, in the side panel's order (${await railIds()})`)
  const railTitles = await page.locator('.rail-mark').evaluateAll(els => els.map(el => el.title))
  check(JSON.stringify(railTitles) === JSON.stringify(projectNames), `each named in its tooltip (${railTitles.join(', ')})`)
  check((await page.locator('.rail-mark .project-icon, .rail-mark .theme-swatch').count()) === projectNames.length, "each mark the project's icon or swatch")
  const railLeftovers = await page.locator('.sidebar .project-row, .sidebar .session-row, .sidebar-foot, .sidebar .resize-x, .sidebar .brand').count()
  check(railLeftovers === 0, `and nothing else: no rows, footer, title or resize handle (${railLeftovers})`)
  const railWidth = (await page.locator('.sidebar').boundingBox()).width
  const mainLeft = (await page.locator('main.main').boundingBox()).x
  check(railWidth <= 49 && mainLeft <= 49, `the main view takes the freed width (rail ${railWidth} px, main view from ${mainLeft})`)
  await page.locator('.rail-mark[data-project="side-project"]').click()
  check(!!(await until(async () => (await page.locator('.tab.active').getAttribute('title')) === 'side-project:side-project')), "a click on a project's mark opens its main board")
  check((await page.locator('.rail-mark.active').getAttribute('data-project')) === 'side-project', 'and the mark shows its project is in front')
  const railButtons = await page.locator('.rail .sidebar-head button').evaluateAll(els => els.map(el => el.getAttribute('aria-label')))
  check(JSON.stringify(railButtons) === JSON.stringify(['Expand the side panel', 'Search everywhere', "Corkboard settings: this machine's, for every project"]), `the rail's head has search and the gear under its button (${railButtons.join(', ')})`)
  await page.locator('.rail .sidebar-head').getByRole('button', { name: 'Search everywhere' }).click()
  check(!!(await until(async () => (await page.getByRole('dialog', { name: 'Search everywhere' }).count()) === 1)), "the rail's search button opens search everywhere")
  await page.keyboard.press('Escape')
  await page.locator('.rail .sidebar-head').getByRole('button', { name: /Corkboard settings/ }).click()
  check((await settingsHeading()) === 'Agents', 'and the gear opens the settings with the panel folded')
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await until(async () => (await appDialogs().count()) === 0)
  await page.locator('.sidebar-head').getByRole('button', { name: 'Expand the side panel' }).click()
  check(!!(await until(async () => (await page.locator('.project-row').count()) === projectNames.length)), 'its button unfolds the side panel again')
  check((await page.locator('.sidebar-foot').count()) === 1 && (await page.locator('.sidebar .resize-x').count()) === 1, 'with its footer and resize handle')
  check((await page.locator('.sidebar').boundingBox()).width > 150, 'at its width before')

  // ---- several code repos: the engine fork beside the game ----
  const engineRepo = path.join(scratch, 'engine')
  mkdirSync(engineRepo)
  execFileSync('git', ['init', '-q', '-b', 'master'], { cwd: engineRepo })
  execFileSync('git', ['-c', 'user.email=e@x', '-c', 'user.name=E', 'commit', '-q', '--allow-empty', '-m', `Louder drills in the engine\n\nCard: ${COMMITTED}`], { cwd: engineRepo })
  // The engine's first status takes a while, as a big tree's does when the disk reads its files
  // for the first time: git asks this stand-in for a file system monitor before it answers, and
  // the stand-in takes its time, once.
  const slowStatus = path.join(scratch, 'slow-status.sh')
  const wasSlow = path.join(scratch, 'slow-status-done')
  const inShell = file => file.split(path.sep).join('/')
  writeFileSync(slowStatus, `#!/bin/sh\nif [ ! -f "${inShell(wasSlow)}" ]; then : > "${inShell(wasSlow)}"; sleep 2; fi\n`)
  chmodSync(slowStatus, 0o755)
  execFileSync('git', ['config', 'core.fsmonitor', `'${inShell(slowStatus)}'`], { cwd: engineRepo })
  await showMain()
  await page.getByRole('tab', { name: 'Board', exact: true }).click().catch(() => {})
  await page.locator('.board-head').getByRole('button', { name: 'Board settings', exact: true }).click()
  await settingsSection('repos')
  await dialog.getByRole('button', { name: 'Add a code repo' }).click()
  const firstRepo = dialog.getByRole('group', { name: 'Code repo 1' })
  const secondRepo = dialog.getByRole('group', { name: 'Code repo 2' })
  check((await firstRepo.getByLabel('Shared path').inputValue()) === codeRepo, 'a second repo keeps the first as the main one')
  await firstRepo.getByLabel(/^Name/).fill('game')
  await firstRepo.getByLabel('What it is').fill('the game')
  await secondRepo.getByLabel(/^Name/).fill('engine')
  await secondRepo.getByLabel('What it is').fill('the engine fork the game runs on')
  await secondRepo.getByLabel('Shared path').fill(engineRepo)
  // The engine's own run command, beside the board's for the game, in the Run section.
  await settingsSection('run')
  await dialog.getByLabel('Command in engine').fill(mainMeta.run.command)
  await shot('22-several-repos-settings')
  const repoNames = () => repoPanel.locator('.repo-name').allTextContents()
  await dialog.getByRole('button', { name: 'Save' }).click()
  // What the bar shows from the save until both repos have answered.
  const boxesMeanwhile = []
  const bothBoxes = await until(async () => {
    const now = (await repoNames()).join()
    if (boxesMeanwhile.at(-1) !== now) boxesMeanwhile.push(now)
    return now === 'game,engine'
  }, 15000)
  await until(async () => (await appDialogs().count()) === 0)
  const savedMeta = JSON.parse(readFileSync(path.join(root, MAIN.path, 'board.json'), 'utf8'))
  check(
    savedMeta.codeRepo === codeRepo && JSON.stringify(savedMeta.repos?.map(r => [r.name, r.path])) === JSON.stringify([['game', codeRepo], ['engine', engineRepo]]),
    `board.json names both repos, the main one also as codeRepo (${JSON.stringify(savedMeta.repos)})`,
  )
  check(!!bothBoxes, `the status bar has a box per repo, named (${(await repoNames()).join()})`)
  check(
    !boxesMeanwhile.includes('') && boxesMeanwhile.includes('game'),
    `it kept a box while the engine's slow first status was read, the game's not waiting for it (${boxesMeanwhile.join(' → ')})`,
  )
  execFileSync('git', ['config', '--unset', 'core.fsmonitor'], { cwd: engineRepo })
  check((await repoPanel.getByRole('group', { name: 'engine', exact: true }).locator('.repo-branch').textContent()) === 'master', "each box shows its own repo's branch")
  const edges = await repoPanel.locator('.repo-box').evaluateAll(els => els.map(el => getComputedStyle(el, '::before').backgroundColor))
  check(new Set(edges).size === 2, `each with a colour edge of its own, from its name (${edges.join(' / ')})`)
  check(
    savedMeta.run?.command === mainMeta.run.command && savedMeta.repos?.[1]?.run?.command === mainMeta.run.command && !savedMeta.repos?.[0]?.run,
    `the game's run stays the board's, the engine's goes on its entry (${JSON.stringify(savedMeta.repos)})`,
  )
  const engineLine = repoPanel.getByRole('group', { name: 'engine', exact: true })
  const gameLine = repoPanel.getByRole('group', { name: 'game', exact: true })
  check((await gameLine.getByRole('button', { name: 'Run' }).count()) === 1 && (await engineLine.getByRole('button', { name: 'Run' }).count()) === 1, 'each repo with a run has its own Run')
  const runsBeforeEngine = runs().length
  await engineLine.getByRole('button', { name: 'Run' }).click()
  check(await until(() => runs().length === runsBeforeEngine + 1, 15000), "the engine's Run starts its command")
  check(samePath(runs().at(-1), engineRepo), "in the engine's checkout")
  const engineTabs = page.locator('.session-row', { hasText: `Run: ${MAIN.title} · engine` })
  check((await engineTabs.count()) === 1, `in a tab named after the board and the repo (Run: ${MAIN.title} · engine)`)
  check(
    (await engineLine.getByRole('button', { name: 'Stop' }).count()) === 1 && (await gameLine.getByRole('button', { name: 'Run' }).count()) === 1,
    "the engine's Run is Stop, the game's still Run",
  )
  await engineLine.getByRole('button', { name: 'Stop' }).click()
  check(await until(async () => (await engineLine.getByRole('button', { name: 'Run' }).count()) === 1, 10000), 'Stop ends it')
  await engineTabs.first().click({ button: 'middle' })
  check(await until(async () => (await engineTabs.count()) === 0), 'and its tab closes')
  // A right-click on a repo's box opens a terminal in that repo, on a greyed-out button too (the
  // engine has no remote to push to).
  const enginePush = engineLine.getByRole('button', { name: 'Push' })
  check(await enginePush.isDisabled(), "the engine's Push is greyed out: it has no remote")
  await enginePush.click({ button: 'right', force: true })
  const repoMenu = page.locator('.ctx-menu')
  check(!!(await until(async () => (await repoMenu.locator('.ctx-label').allTextContents()).join() === 'Open terminal here')), "a right-click on a repo's box offers a terminal there")
  await repoMenu.getByRole('menuitem', { name: 'Open terminal here' }).click()
  const engineShell = page.locator('.session-row', { hasText: 'shell · engine' })
  check(!!(await until(async () => (await engineShell.count()) === 1 && (await sessionInFront(page)), 15000)), 'which comes to the front, named after the repo')
  const engineShellCwd = await page.evaluate(async () => (await window.corkboard.pty.list()).find(t => t.title === 'shell · engine')?.cwd)
  check(!!engineShellCwd && samePath(engineShellCwd, engineRepo), `in the engine's folder, not the main repo's (${engineShellCwd})`)
  await engineShell.first().click({ button: 'middle' })
  check(!!(await until(async () => (await engineShell.count()) === 0)), 'and a middle click ends it')
  await backToBoard()
  await page.locator('.filter').fill(COMMITTED)
  await closeCard()
  await page.locator('.card', { hasText: COMMITTED }).first().click()
  await showCommits()
  check(!!(await until(async () => (await page.locator('.card-modal .commits li').count()) === 2)), `${COMMITTED} lists its commits in both repos`)
  check((await page.locator('.card-modal .commits .commit-repo').allTextContents()).sort().join() === 'engine,game', 'each marked with its repo')
  await page.locator('.card-modal .commits li', { hasText: 'Louder drills' }).locator('.commit-line').click()
  check(!!(await until(async () => (await page.locator('.card-modal .commits .files').count()) === 1)), "a commit of the other repo opens its files from that repo")
  const repoChips = page.locator('.card-modal .card-repos .chip')
  check((await repoChips.allTextContents()).join() === 'game,engine', "the card has the board's repos, the card on all of them")
  await shot('23-several-repos-drawer')
  // Tackled in a worktree: it starts in the main repo and gets a worktree of the engine, on the
  // same branch.
  const callsBeforeRepos = sessionCalls().length
  await tackleIn('In a terminal, in a worktree')
  // The board repo is trusted by now, the engine not: only it is asked about, and Start anyway
  // starts the session as before, for Claude Code to ask in it.
  const engineTrust = page.getByRole('dialog').filter({ hasText: 'Trust this folder for Claude once?' })
  check(!!(await until(async () => (await engineTrust.count()) === 1)), 'a session handed another code repo asks about that one too')
  const engineAsked = (await engineTrust.textContent()) ?? ''
  check(engineAsked.includes(engineRepo) && !engineAsked.includes(root), `naming the engine's repo alone (${engineAsked})`)
  await engineTrust.getByRole('button', { name: 'Start anyway' }).click()
  const reposArgs = (await until(() => sessionCalls()[callsBeforeRepos], 15000)).split('\0')
  const reposTree = reposArgs[reposArgs.indexOf('-w') + 1]
  const engineTree = path.join(engineRepo, '.claude', 'worktrees', reposTree)
  check(reposArgs[0] === '--add-dir' && reposArgs[1] === path.join(root, MAIN.path) && reposArgs[2] === engineTree, `the session gets the engine's worktree with --add-dir (${reposArgs.slice(0, 5).join(' ')})`)
  check(existsSync(engineTree) && execFileSync('git', ['branch', '--show-current'], { cwd: engineTree }).toString().trim() === `worktree-${reposTree}`, `a worktree of the engine on worktree-${reposTree}`)
  const reposPrompt = reposArgs.at(-2) ?? ''
  check(reposPrompt.includes(`This work spans 2 code repos:\n- game (${path.join(codeRepo, '.claude', 'worktrees', reposTree)}; you start here): the game\n- engine (${engineTree}): the engine fork the game runs on`), 'the prompt names each repo, its worktree and what it is')
  check(reposPrompt.includes(`trailer on every commit you make for this card, in every one of the code repos above`), 'and puts the trailer in every one of them')
  check((sessionEnvs()[callsBeforeRepos] ?? {}).CORKBOARD_REPOS === engineTree, "the mod's environment names the other repo")
  check(!('CLAUDE_CONFIG_DIR' in (sessionEnvs()[callsBeforeRepos] ?? {})), 'and a personal project\'s session runs under the usual account, a work one set or not')
  check(!!(await until(() => readFileSync(cardFileOf(COMMITTED), 'utf8').includes(`- ${engineTree}`))), 'the card records the folder for a resume')
  // Resumed, it gets the same folders a new session does: its board's, then the engine's worktree,
  // the engine still asked about first.
  // While its session still runs, its row's Show brings it to the front rather than resuming it a
  // second time.
  await backToBoard()
  const reposRow = page.locator('.card-modal .session').first()
  const reposTab = page.locator('.session-row.active')
  check((await reposTab.count()) === 0, 'with the board in front, no session row is lit')
  await reposRow.getByRole('button', { name: 'Show' }).click()
  check(
    !!(await until(async () => (await reposTab.count()) === 1 && (await sessionInFront(page)))),
    "a running session's Show brings it to the front",
  )
  await reposTab.click({ button: 'middle' })
  const closeRunning = appDialogs().getByRole('button', { name: 'Close terminal' })
  if (await until(async () => (await closeRunning.count()) === 1, 2000)) await closeRunning.click()
  await backToBoard()
  const callsBeforeResume = sessionCalls().length
  await reposRow.getByRole('button', { name: 'Resume' }).click()
  check(!!(await until(async () => (await engineTrust.count()) === 1)), 'a resume asks about the untrusted repo too')
  await engineTrust.getByRole('button', { name: 'Start anyway' }).click()
  const resumeArgs = (await until(() => sessionCalls()[callsBeforeResume], 15000))?.split('\0') ?? []
  check(
    resumeArgs[0] === '--add-dir' && resumeArgs[1] === path.join(root, MAIN.path) && resumeArgs[2] === engineTree && resumeArgs.includes('--resume'),
    `a resume hands back the board's folder and the engine's worktree (${resumeArgs.slice(0, 4).join(' ')})`,
  )
  check((sessionEnvs()[callsBeforeResume] ?? {}).CORKBOARD_REPOS === engineTree, "and the mod's environment names the engine alone")
  // Kept to the engine: its session starts there, alone.
  await backToBoard()
  await repoChips.filter({ hasText: 'engine' }).click()
  check(!!(await until(() => readFileSync(cardFileOf(COMMITTED), 'utf8').includes('repos:\n  - engine'))), 'picking a repo writes repos: on the card')
  check((await page.locator('.card-modal .card-repos .chip[aria-pressed="true"]').allTextContents()).join() === 'engine', 'and the card shows it alone picked')
  const enginePrompt = await page.evaluate(async ([key, id]) => window.corkboard.tackle.prompt({ boardPath: key, cardIds: [id], mode: 'local' }), [mainKey(), COMMITTED])
  check(enginePrompt.includes(`this work is in one of them:\n- engine (${engineRepo}; you start here)`), 'its prompt starts in the engine alone')
  await page.locator('.filter').fill('')
  // Back to the one repo the rest of the test knows.
  await closeCard()
  await page.locator('.board-head').getByRole('button', { name: 'Board settings', exact: true }).click()
  await settingsSection('repos')
  await dialog.getByRole('group', { name: 'Code repo 2' }).getByRole('button', { name: 'Remove' }).click()
  await dialog.getByRole('button', { name: 'Save' }).click()
  await until(async () => (await appDialogs().count()) === 0)
  check(!!(await until(async () => (await repoPanel.locator('.repo-box').count()) === 1)), 'removing the engine leaves one box')

  // Table view.
  await showMain()
  await page.getByRole('tab', { name: 'Table', exact: true }).click()
  check((await page.locator('.table-view tbody tr').count()) > 100, 'table lists the cards')
  const viewTh = await page.locator('.table-view th').first().evaluate(th => ({ wrap: getComputedStyle(th).whiteSpace, position: getComputedStyle(th).position }))
  check(viewTh.wrap === 'nowrap' && viewTh.position === 'sticky', `the Table view's headers keep their own rules (${JSON.stringify(viewTh)})`)
  await shot('07-table')
  // Shift-click selects the rows from the last one Ctrl-clicked, as sorted: among one board's, as a
  // selection is a board's, so the child boards' cards are filtered out first.
  await closeCard()
  await page.locator('.table-boards').getByRole('button', { name: MAIN.title, exact: true }).click()
  const tableRows = page.locator('.table-view tbody tr')
  const tableRangeIds = await tableRows.evaluateAll(rows => rows.slice(1, 5).map(r => r.querySelector('td').textContent))
  await tableRows.nth(1).click({ modifiers: ['ControlOrMeta'] })
  await tableRows.nth(4).click({ modifiers: ['Shift'] })
  const tableRangeGot = await page.locator('.table-view tbody tr.selected').evaluateAll(rows => rows.map(r => r.querySelector('td').textContent))
  check(
    tableRangeGot.join(',') === tableRangeIds.join(','),
    `Shift-click in the table selects the rows from the anchor (${tableRangeGot.join(',')})`,
  )
  check(await page.evaluate(() => getSelection().toString() === ''), 'and selects no text across them')
  // A click below the rows clears it: filtered down to one row, the table has room below it.
  await page.locator('.board-head .filter').fill(tableRangeIds[0])
  const lastRow = await tableRows.last().boundingBox()
  await page.mouse.click(lastRow.x + 40, lastRow.y + lastRow.height + 40)
  check(await until(async () => (await page.locator('.selection-bar').count()) === 0), "a click on the table's empty rows clears the selection")
  await page.locator('.board-head .filter').fill('')

  // A layout saved by an older build names the Archive page it had in front (archiveFront): every
  // save from here to the quit writes one, which the restart must read past.
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key === 'corkboard.ui') value = JSON.stringify({ ...JSON.parse(value), archiveFront: 'side-project' })
      return setItem.call(this, key, value)
    }
    localStorage.setItem('corkboard.ui', localStorage.getItem('corkboard.ui') ?? '{}')
  })

  // Folded again for the restart, which finds it so. (Unfolded until now: the sessions are listed
  // in the side panel.)
  await page.locator('.sidebar-head').getByRole('button', { name: 'Collapse the side panel' }).click()
  await page.locator('.sidebar.rail').waitFor()
  // Quit with a session in front, the board's tab on MAIN: its sessions gone with the app, the
  // restart comes back on the board. (A shell, from the project's mark, if no session has a tab.)
  if (!(await page.locator('.agent-tab').count())) {
    await page.locator(`.rail-mark[data-project="${mainProject}"]`).click({ button: 'right' })
    await page.locator('.ctx-menu').getByRole('menuitem', { name: 'New terminal' }).click()
  } else if (!(await sessionInFront(page))) await page.keyboard.press('Control+Backquote')
  check(
    !!(await until(async () => (await sessionInFront(page)) && (await page.evaluate(() => JSON.parse(localStorage.getItem('corkboard.ui') ?? '{}').mode)) === 'agents')),
    'a session is in front at the quit, and saved so with the layout',
  )

  // A change made just before quitting: the quit commits and pushes it (the same work an update's
  // install waits for).
  const rsKey = mainKey()
  quitCard = await page.evaluate(async key => {
    const board = await window.corkboard.boards.load(key)
    const card = board.cards.find(c => c.list && !c.archived)
    await window.corkboard.cards.update(key, card.id, { title: `${card.title} (renamed at quit)` })
    return card.id
  }, rsKey)
} catch (error) {
  console.log('FAIL', error)
  failures++
  await shot('99-failure').catch(() => {})
} finally {
  // A failure can leave a file unsaved, and the quit would then wait on a native question no one
  // is there to answer, until CI's timeout: it is answered with Quit without saving.
  await app.evaluate(({ dialog }) => (dialog.showMessageBoxSync = () => 0)).catch(() => {})
  await app.close()
}
if (quitCard) {
  const pushed = execFileSync('git', ['show', `main:${MAIN.path}/cards/${quitCard}.md`], { cwd: remote }).toString()
  check(pushed.includes('(renamed at quit)'), `quitting committed and pushed ${quitCard}, changed just before`)
}

// ---- after a restart: what this machine remembers ----
if (rememberedOrder) {
  const again = await launchApp()
  const pageAgain = await again.firstWindow()
  pageAgain.on('pageerror', e => {
    console.log('PAGE ERROR (restart)', e.message)
    failures++
  })
  try {
    await pageAgain.setViewportSize({ width: 1500, height: 940 }).catch(() => {})
    await pageAgain.locator('.sidebar').waitFor()
    const railAgain = await until(async () => {
      const ids = await pageAgain.locator('.rail-mark').evaluateAll(els => els.map(el => el.dataset.project))
      return ids.length === rememberedOrder.projects.length && ids
    })
    check(JSON.stringify(railAgain) === JSON.stringify(rememberedOrder.projects), `after a restart the side panel is still folded to its rail, marks in order (${railAgain})`)
    // Its sessions ended with the app: left on a session, it starts on its board, with none to show.
    check(
      !!(await until(async () => (await boardInFront(pageAgain)) && (await pageAgain.locator('.agent-tab').count()) === 0 && (await pageAgain.locator('.board-pane').count()) === 1)),
      'after a restart left on a session, the window starts on its board, no session being left to show',
    )
    check(
      !!(await until(async () => ((await pageAgain.locator('.tab.active').getAttribute('title').catch(() => '')) ?? '') === `${mainProject}:${MAIN.path}`)),
      'on the board tab it had in front',
    )
    check(
      !!(await until(async () => (await pageAgain.locator('.board-pane').count()) === 1)) &&
        !((await pageAgain.locator('.tab.active').textContent()) ?? '').includes('Archive') &&
        (await pageAgain.locator('.settings-window').count()) === 0,
      "after a restart, a saved layout's archiveFront from an older build is read past: the board is in front",
    )
    check(
      !!(await until(() => pageAgain.evaluate(() => !('archiveFront' in JSON.parse(localStorage.getItem('corkboard.ui') ?? '{}'))))),
      'and the next save of the layout drops it',
    )
    await pageAgain.locator('.sidebar-head').getByRole('button', { name: 'Expand the side panel' }).click()
    const idsAgain = () => pageAgain.locator('.project').evaluateAll(els => els.map(el => el.dataset.project))
    const restartedIds = await until(async () => {
      const ids = await idsAgain()
      return ids.length === rememberedOrder.projects.length && ids
    })
    check(JSON.stringify(restartedIds) === JSON.stringify(rememberedOrder.projects), `after a restart the projects keep the dragged order (${restartedIds})`)
  } catch (error) {
    console.log('FAIL (restart)', error)
    failures++
    await pageAgain.screenshot({ path: path.join(shots, '99-restart-failure.png') }).catch(() => {})
  } finally {
    await again.evaluate(({ dialog }) => (dialog.showMessageBoxSync = () => 0)).catch(() => {})
    await again.close()
  }
}

writeFileSync(path.join(shots, 'main-process.log'), mainLog.join(''))
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed')
console.log(`scratch: ${scratch}\nshots: ${shots}`)
process.exit(failures ? 1 : 0)
