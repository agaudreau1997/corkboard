// The shell the terminals run, per platform, and the one-off runs beside them (`claude --version`,
// the headless `claude -p` of a suggestion). A command (argv) must reach the program unchanged
// whatever it holds (a prompt has quotes, backticks and newlines), so it is never pasted into a
// shell line: bash gets it as "$@", PowerShell as a JSON array in an environment variable.
//
// PowerShell before 7.3 (Windows PowerShell 5.1 among them) puts an argument on a program's command
// line as it is, in double quotes if it has whitespace, so a quote inside it ends the quoting and
// vanishes. It is given the arguments escaped for that (legacyArg) instead, and they come out
// right whether the command is a program or a .ps1 that passes its arguments on to one, as npm's
// `claude.ps1` does.

import { existsSync } from 'node:fs'
import path from 'node:path'

export const WINDOWS = process.platform === 'win32'

/** PowerShell 7 when installed: it passes arguments to a program as they are, with no escaping. */
export function powershell(): string {
  const dirs = (process.env.PATH ?? '').split(path.delimiter)
  for (const dir of dirs) if (dir && existsSync(path.join(dir, 'pwsh.exe'))) return path.join(dir, 'pwsh.exe')
  const standard = path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe')
  return existsSync(standard) ? standard : 'powershell.exe'
}

/**
 * An argument escaped so that PowerShell before 7.3 hands it to a program intact. It quotes an
 * argument only when it sees whitespace outside double quotes, and it counts escaped quotes too: an
 * argument whose every space follows an odd number of quotes (`"Ideas list`) still comes apart.
 * Corkboard's never do; each starts with a word and a space, or has no quote at all.
 */
export function legacyArg(arg: string): string {
  if (!arg) return '""'
  const escaped = arg.replace(/(\\*)"/g, '$1$1\\"')
  const quoted = /^(?:[^"]*"[^"]*")*[^"]*\s/.test(escaped)
  return quoted ? escaped.replace(/(\\+)$/, '$1$1') : escaped
}

// Runs CORKBOARD_ARGS as a command. ConvertFrom-Json in 5.1 writes an array out as one object,
// which @() would wrap whole, so ForEach-Object unrolls it into its strings.
const RUN_ARGS =
  '$v = $PSVersionTable.PSVersion; ' +
  "if ($v.Major -gt 7 -or ($v.Major -eq 7 -and $v.Minor -ge 3)) { $PSNativeCommandArgumentPassing = 'Standard'; $j = $env:CORKBOARD_ARGS } " +
  "else { $PSNativeCommandArgumentPassing = 'Legacy'; $j = $env:CORKBOARD_ARGS_LEGACY }; " +
  'Remove-Item Env:CORKBOARD_ARGS, Env:CORKBOARD_ARGS_LEGACY; ' +
  '$a = @($j | ConvertFrom-Json | ForEach-Object { $_ }); $rest = @($a | Select-Object -Skip 1); & $a[0] @rest'

/** What a Claude Code session sets for what it runs, left out when the app runs from one. */
const SESSION_VARS = /^(CLAUDE_CODE_|CLAUDE_PID$|CLAUDE_EFFORT$)/

/**
 * What electron-vite sets for a dev build (`npm run dev`) to find its renderer, always left out: a
 * session started from a dev build that builds or tests Corkboard itself would otherwise load the
 * dev server's renderer in place of its own build (`npm run e2e` timing out on new UI).
 */
const DEV_BUILD_VARS = new Set(['ELECTRON_RENDERER_URL', 'NODE_ENV_ELECTRON_VITE', 'ELECTRON_CLI_ARGS', 'ELECTRON_EXEC_PATH', 'ELECTRON_MAJOR_VER'])

/**
 * The app's environment as the terminals inherit it, without what marks a Claude Code session.
 * When Corkboard itself runs from one (a `claude` that started `npm run dev`), it inherits
 * `CLAUDECODE` and the session's `CLAUDE_CODE_*` variables, and an interactive `claude` started with
 * them writes no transcript, so the session would have no rich view (tried with 2.1.332). Only then
 * are `CLAUDE_CODE_*` left out, with that session's `CLAUDE_PID` and `CLAUDE_EFFORT`, which would
 * pass its process and its effort on to a session of its own: set by the person themselves, without
 * `CLAUDECODE`, they are their settings (`CLAUDE_CODE_USE_BEDROCK`), and stay. What the app adds
 * for a session comes after. A dev build's own variables (`DEV_BUILD_VARS`) are always left out.
 */
export function inheritedEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const inSession = env.CLAUDECODE !== undefined
  const kept: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || key === 'CLAUDECODE' || DEV_BUILD_VARS.has(key) || (inSession && SESSION_VARS.test(key))) continue
    kept[key] = value
  }
  return kept
}

export type ShellLaunch = { file: string; args: string[]; env: Record<string, string> }

/**
 * An interactive shell that first runs `command` (if any) and stays open afterwards, so the tab
 * remains a usable terminal once Claude exits. Unix shells start as login shells, which is what
 * puts nvm's `claude` on the PATH when the app was started from a desktop menu. `extra` goes into
 * the environment the shell starts with: what the tab holds, for the companion mod.
 */
export function shellLaunch(command?: string[], extra?: Record<string, string>): ShellLaunch {
  const env: Record<string, string> = {
    ...inheritedEnv(),
    ...extra,
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
  }
  if (WINDOWS) {
    const file = powershell()
    if (!command) return { file, args: ['-NoLogo'], env }
    // Both forms: which one is wanted depends on the PowerShell that runs, and pwsh may be any version.
    env.CORKBOARD_ARGS = JSON.stringify(command)
    env.CORKBOARD_ARGS_LEGACY = JSON.stringify([command[0], ...command.slice(1).map(legacyArg)])
    return { file, args: ['-NoLogo', '-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', RUN_ARGS], env }
  }
  const userShell = process.env.SHELL || '/bin/bash'
  if (!command) return { file: userShell, args: ['-l', '-i'], env }
  // bash -c 'script' name args...: the args are "$@" inside the script.
  return {
    file: '/bin/bash',
    args: ['-l', '-i', '-c', `"$@"; exec "${userShell}" -l -i`, 'corkboard', ...command],
    env,
  }
}

/**
 * The terminals' shell running a command line someone wrote (a board's run command), as if typed at
 * its prompt, and ending with it: the tab's end is the command's, so the window can tell it stopped.
 * The line is meant for the shell to read, so it goes in whole: as the script of `-c` on Unix, and
 * to PowerShell in an environment variable, for the same reason argv does.
 */
export function shellLine(line: string, extra?: Record<string, string>): ShellLaunch {
  const env: Record<string, string> = {
    ...inheritedEnv(),
    ...extra,
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
  }
  if (WINDOWS) {
    env.CORKBOARD_LINE = line
    const script = '$l = $env:CORKBOARD_LINE; Remove-Item Env:CORKBOARD_LINE; Invoke-Expression $l; exit $LASTEXITCODE'
    return { file: powershell(), args: ['-NoLogo', '-ExecutionPolicy', 'Bypass', '-Command', script], env }
  }
  return { file: process.env.SHELL || '/bin/bash', args: ['-l', '-i', '-c', line], env }
}

/**
 * The same shell, running `command` (argv) once and exiting, for a `claude -p` the app reads the
 * output of: its prompt holds quotes and newlines, so it goes through the same env the terminals
 * use rather than a shell line, and a login shell still finds an nvm `claude` on the PATH. `extra`
 * goes into its environment (the work account's config folder, for a work project).
 */
export function shellRun(command: string[], extra?: Record<string, string>): ShellLaunch {
  const env: Record<string, string> = { ...inheritedEnv(), ...extra }
  if (WINDOWS) {
    env.CORKBOARD_ARGS = JSON.stringify(command)
    env.CORKBOARD_ARGS_LEGACY = JSON.stringify([command[0], ...command.slice(1).map(legacyArg)])
    return { file: powershell(), args: ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', RUN_ARGS], env }
  }
  return { file: '/bin/bash', args: ['-lic', '"$@"', 'corkboard', ...command], env }
}

/** A one-off script in the same shell, for `claude --version`. */
export function shellProbe(script: { unix: string; windows: string }): { file: string; args: string[] } {
  if (WINDOWS) return { file: powershell(), args: ['-NoLogo', '-NoProfile', '-Command', script.windows] }
  return { file: '/bin/bash', args: ['-lic', script.unix] }
}
