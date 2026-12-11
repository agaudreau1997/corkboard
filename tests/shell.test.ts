import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { inheritedEnv, legacyArg, shellLaunch, shellLine, shellRun } from '../src/main/shell'

describe('legacyArg', () => {
  it('leaves an argument with no quote alone, but doubles a trailing backslash it will quote', () => {
    expect(legacyArg('--add-dir')).toBe('--add-dir')
    expect(legacyArg('C:\\boards\\')).toBe('C:\\boards\\')
    expect(legacyArg('C:\\my boards\\')).toBe('C:\\my boards\\\\')
  })

  it('escapes quotes and the backslashes before them', () => {
    expect(legacyArg('move it to "Done"')).toBe('move it to \\"Done\\"')
    expect(legacyArg('a\\"b')).toBe('a\\\\\\"b')
  })

  it('keeps an empty argument', () => {
    expect(legacyArg('')).toBe('""')
  })
})

describe('inheritedEnv', () => {
  it("leaves out a Claude Code session's variables when the app runs from one", () => {
    const env = inheritedEnv({
      PATH: '/bin',
      CLAUDECODE: '1',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      CLAUDE_CODE_SESSION_ID: 'x',
      CLAUDE_PID: '4242',
      CLAUDE_EFFORT: 'high',
      CLAUDE_CONFIG_DIR: '/work',
    })
    expect(env).toEqual({ PATH: '/bin', CLAUDE_CONFIG_DIR: '/work' })
  })

  it("leaves out a dev build's electron-vite variables, and keeps the person's other ELECTRON_ ones", () => {
    const env = inheritedEnv({
      PATH: '/bin',
      ELECTRON_RENDERER_URL: 'http://localhost:5173',
      NODE_ENV_ELECTRON_VITE: 'development',
      ELECTRON_CLI_ARGS: '[]',
      ELECTRON_EXEC_PATH: '/x/electron',
      ELECTRON_MAJOR_VER: '44',
      ELECTRON_OZONE_PLATFORM_HINT: 'wayland',
    })
    expect(env).toEqual({ PATH: '/bin', ELECTRON_OZONE_PLATFORM_HINT: 'wayland' })
  })

  it("keeps the person's own CLAUDE_CODE_ settings otherwise", () => {
    expect(inheritedEnv({ PATH: '/bin', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_EFFORT: 'low' })).toEqual({
      PATH: '/bin',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_EFFORT: 'low',
    })
  })

  it('still gives a session what the app adds for it', () => {
    const saved = { ...process.env }
    process.env.CLAUDECODE = '1'
    process.env.CLAUDE_CODE_SESSION_ID = 'parent'
    try {
      const { env } = shellLaunch(['claude'], { CLAUDE_CODE_ENABLE_FUNCTION_HOOKS: '1' })
      expect(env.CLAUDECODE).toBeUndefined()
      expect(env.CLAUDE_CODE_SESSION_ID).toBeUndefined()
      expect(env.CLAUDE_CODE_ENABLE_FUNCTION_HOOKS).toBe('1')
      expect(shellRun(['claude', '-p', 'x']).env.CLAUDECODE).toBeUndefined()
      expect(shellLine('npm run dev').env.CLAUDE_CODE_SESSION_ID).toBeUndefined()
    } finally {
      process.env = saved
    }
  })
})

// The real thing: each PowerShell on this machine runs the launcher, and the program records the
// argv it got. PowerShell runs a program itself, and a .ps1 like npm's `claude.ps1` in-process,
// which passes its arguments on to node.
describe.runIf(process.platform === 'win32')('shellLaunch on Windows', () => {
  let dir: string
  let echo: string
  let forward: string
  const got = () => path.join(dir, 'argv.json')

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'corkboard-shell-'))
    echo = path.join(dir, 'echo.mjs')
    writeFileSync(
      echo,
      `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(got())}, JSON.stringify(process.argv.slice(2)))\n`,
    )
    const psQuote = (s: string) => `'${s.replaceAll("'", "''")}'`
    forward = path.join(dir, 'forward.ps1')
    writeFileSync(forward, `& ${psQuote(process.execPath)} ${psQuote(echo)} @args\r\n`)
  })

  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  const args = [
    '--add-dir',
    'C:\\Program Files\\boards\\',
    '-n',
    'MB-202 Give the drill a "sound" of its own',
    'Tackle card MB-202: move it to "Done" (`list: done`) when done.\nPut a `Card: MB-202` trailer on it.',
    'say \\"hi\\" there',
    "it's $env:PATH; & whoami %PATH%",
    '',
    '✳ émoji 漢字',
    'last',
  ]
  const shells = [...new Set(['powershell.exe', shellLaunch(['x']).file])]

  for (const shell of shells) {
    for (const via of ['a program', 'a .ps1'] as const) {
      it(`${path.basename(shell)} hands every argument to ${via} intact`, () => {
        const command = via === 'a program' ? [process.execPath, echo, ...args] : [forward, ...args]
        const launch = shellLaunch(command)
        rmSync(got(), { force: true })
        // As the terminal would run it, but exiting afterwards and without the person's profile.
        const shellArgs = launch.args.map(a => (a === '-NoExit' ? '-NoProfile' : a))
        execFileSync(shell, shellArgs, { env: launch.env, stdio: 'pipe' })
        expect(JSON.parse(readFileSync(got(), 'utf8'))).toEqual(args)
      })
    }
  }
})

// The one-off runs whose output the app reads (`claude -p`): every argument has to reach the
// program through this platform's own shell, and what it printed has to come back.
describe('shellRun', () => {
  let dir: string
  let echo: string
  let forward: string
  const got = () => path.join(dir, 'run-argv.json')

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'corkboard-run-'))
    echo = path.join(dir, 'echo.mjs')
    writeFileSync(
      echo,
      `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(got())}, JSON.stringify(process.argv.slice(2)))\nconsole.log('{"colors":{"accent":"#f5a623"}}')\n`,
    )
    const psQuote = (s: string) => `'${s.replaceAll("'", "''")}'`
    forward = path.join(dir, 'forward.ps1')
    writeFileSync(forward, `& ${psQuote(process.execPath)} ${psQuote(echo)} @args\r\n`)
  })

  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  // A prompt as a suggestion sends one: quotes, backticks, a newline and shell punctuation.
  const prompt = 'Answer with JSON and nothing else:\n\n{ "colors": { "accent": "#rrggbb" } }\n\n- `background` is the window; $HOME & %PATH% mean nothing here.'
  // On Windows the end-to-end test's stand-in `claude` is a .ps1, as npm's own `claude` is.
  const forms = process.platform === 'win32' ? (['a program', 'a .ps1'] as const) : (['a program'] as const)

  for (const via of forms) {
    it(`hands every argument to ${via} intact, and answers what it printed`, () => {
      const args = ['-p', prompt]
      const command = via === 'a program' ? [process.execPath, echo, ...args] : [forward, ...args]
      const launch = shellRun(command)
      rmSync(got(), { force: true })
      const out = execFileSync(launch.file, launch.args, { env: launch.env, stdio: 'pipe' }).toString()
      expect(JSON.parse(readFileSync(got(), 'utf8'))).toEqual(args)
      expect(out).toContain('"accent":"#f5a623"')
    })
  }
})

// A board's run command: a line the shell reads as written (its quoting is the shell's), whose end
// is the terminal's, exit code included.
describe('shellLine', () => {
  let dir: string
  let echo: string
  const got = () => path.join(dir, 'line-argv.json')

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'corkboard-line-'))
    echo = path.join(dir, 'echo.mjs')
    writeFileSync(
      echo,
      `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(got())}, JSON.stringify(process.argv.slice(2)))\nprocess.exit(3)\n`,
    )
  })

  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('runs the line through the shell and ends with its exit code', () => {
    const call = process.platform === 'win32' ? '& ' : ''
    const launch = shellLine(`${call}"${process.execPath}" "${echo}" 'a b' "c"`)
    let status: number | null = 0
    try {
      execFileSync(launch.file, launch.args, { env: launch.env, stdio: 'pipe' })
    } catch (error) {
      status = (error as { status: number | null }).status
    }
    expect(JSON.parse(readFileSync(got(), 'utf8'))).toEqual(['a b', 'c'])
    expect(status).toBe(3)
  })
})
