// The agent CLIs a session can run: what each takes on its command line, and which of the app's
// features it can serve. Claude Code is the reference, and the first definition; another agent
// fills in what its CLI offers, and a field it leaves out turns that feature off here, in one
// place, rather than in every caller: no resume button without `resume`, the tab's generic status
// without `titleStatus`, no trust check without `trust`, the file rules in the prompt without
// `mcp`, no rich view of a session without `transcript`, and so on.
//
// Pure (no Electron, no Node I/O), so the renderer and the tests can read it. What can't be pure
// (finding a session id an agent only writes once it has started, reading its trust file) is in
// the main process, keyed by the agent's id.

import { claudeTranscriptParser } from './claudetranscript'
import { codexTranscriptParser } from './codextranscript'
import { pasteText, readClaudeMode, readClaudeSuggestion } from './ptyinput'
import type { TranscriptSource } from './transcript'
import type { AppConfig, TerminalStatus } from './types'

export type AgentId = 'claude' | 'agy' | 'codex'

/** The app's MCP server, as a session is handed it: a config file, or its URL and token. */
export type SessionMcp = {
  /** The config file Claude Code reads (`--mcp-config`), readable by the user only. */
  file: string
  url: string
  /** Never written into an argv: an agent that takes the URL inline reads it from the environment. */
  token: string
}

/** What a new local session starts with. */
export type StartOptions = {
  /** The program, as the test seam or the default names it. */
  bin: string
  /** The folder the session starts in (its terminal's), which some agents need to know. */
  cwd?: string
  /** The part of the board repo the session is handed (`boardDirFor` in tackle.ts). */
  boardDir: string
  /** The other code repos' folders (worktrees of them, for a worktree session). */
  dirs?: string[]
  name: string
  /** The id the app minted for it, for an agent that takes one up front (`sessionId: 'given'`). */
  sessionId?: string
  /** The worktree an agent that makes its own (`worktree`) should make and start in. */
  worktree?: string
  /** The MCP server, for an agent that can be handed it (`mcp`). */
  mcp?: SessionMcp
  /** The companion mod's folder, for an agent that takes it (`mod`). */
  pluginDir?: string
  prompt: string
}

/** What a recorded session is opened again with. */
export type ResumeOptions = {
  bin: string
  sessionId: string
  /** The folder the session runs in. */
  cwd?: string
  /** The board's folder, then the other code repos' folders the session was given. */
  dirs?: string[]
  mcp?: SessionMcp
  pluginDir?: string
}

export type AgentDefinition = {
  id: AgentId
  /** As the menus and the tabs name it. */
  name: string
  /**
   * One character standing for it on a session's row, on its own colour (`--agent-<id>` in the
   * stylesheet), so sessions of different agents tell apart at a glance.
   */
  mark: string
  /** The program's name on the PATH. */
  bin: string
  /** The environment variable that stands another program in for it (the tests' seam). */
  binVar: string
  /** The argv of a local session, the program first. */
  start: (opts: StartOptions) => string[]
  /**
   * How the session's id is known: `given`, minted by the app and passed up front; `found`, read
   * from what the agent writes once it has started (the main process knows where).
   */
  sessionId: 'given' | 'found'
  /** The argv that opens a recorded session again. None: the session can't be resumed. */
  resume?: (opts: ResumeOptions) => string[]
  /** It can be handed the app's MCP server for one session. Not: its prompt gives the file rules. */
  mcp?: boolean
  /** What its session's environment needs for the server (a token it reads from a variable). */
  mcpEnv?: (mcp: SessionMcp) => Record<string, string>
  /** It makes the worktree it starts in itself, from a name. Not: the app makes it. */
  worktree?: boolean
  /** Its status from the terminal title it sets. None: the tab's generic status. */
  titleStatus?: (title: string) => TerminalStatus
  /** The environment variable that points it at another config folder (an account). */
  account?: { configVar: string }
  /** The app checks whether it trusts the folders it is handed before it starts. */
  trust?: boolean
  /** The argv of a run that answers one prompt and exits, without the program. None: no such run. */
  headless?: (prompt: string) => string[]
  /** It takes the companion mod. */
  mod?: boolean
  /** The argv of a cloud session (a new one from a prompt, or one opened again by id or URL), without the program. */
  cloud?: (promptOrTarget: string) => string[]
  /** The instructions file it reads by itself in a folder. */
  instructions: string
  /** The argv that updates the program itself, without the program. None: the settings offer no update. */
  update?: string[]
  /** Where it writes a session's transcript, and how to read it. None: no rich view, the terminal only. */
  transcript?: TranscriptSource
  /**
   * The permission mode its TUI shows on screen (`rows`, top to bottom), by the mode's own name,
   * or undefined when it can't be read. None: the rich view shows the transcript's mode alone.
   */
  modeOnScreen?: (rows: string[]) => string | undefined
  /**
   * The next prompt its TUI suggests in its empty box, read off the screen's rows and the same rows
   * with only their faint characters (`readClaudeSuggestion`). None: the rich view suggests nothing.
   */
  suggestionOnScreen?: (rows: string[], faint: string[]) => string | undefined
  /**
   * What its TUI is typed to take a message with images: the text and the images' paths, as the
   * paste or pastes it turns into the message's attachments, with no Enter after them. None: no
   * images from the rich view.
   */
  imagePaste?: (text: string, paths: string[]) => string
  /**
   * Its TUI hands the messages queued during a turn back to its box when the turn is interrupted
   * (Esc), so an Esc, then an Enter once the transcript says the queue was emptied, sends them at
   * once. None: a queued message waits for the agent's next step.
   */
  sendQueuedNow?: boolean
}

/**
 * Claude Code. `--add-dir` and `--mcp-config` take lists and swallow every argument up to the
 * next option, so they come first: placed last, `--add-dir` ate the prompt, and Claude started
 * with no prompt at all. `--plugin-dir` takes one path but is repeatable, so it keeps their
 * company. The prompt is last, after options that take exactly one value.
 */
export const CLAUDE_CODE: AgentDefinition = {
  id: 'claude',
  name: 'Claude Code',
  mark: '✳',
  bin: 'claude',
  binVar: 'CORKBOARD_CLAUDE_BIN',
  start: o => {
    const command = [o.bin, '--add-dir', o.boardDir, ...(o.dirs ?? [])]
    if (o.mcp) command.push('--mcp-config', o.mcp.file)
    if (o.pluginDir) command.push('--plugin-dir', o.pluginDir)
    command.push('-n', o.name)
    if (o.sessionId) command.push('--session-id', o.sessionId)
    if (o.worktree) command.push('-w', o.worktree)
    command.push(o.prompt)
    return command
  },
  sessionId: 'given',
  resume: o => {
    const command = [o.bin]
    if (o.dirs?.length) command.push('--add-dir', ...o.dirs)
    if (o.mcp) command.push('--mcp-config', o.mcp.file)
    if (o.pluginDir) command.push('--plugin-dir', o.pluginDir)
    command.push('--resume', o.sessionId)
    return command
  },
  mcp: true,
  worktree: true,
  // Claude Code (read from 2.1.289) titles the terminal "◐ <topic>" / "◑ <topic>" while it works,
  // flipping between the two, and "✳ <topic>" when it stops: at its prompt, or asking something.
  titleStatus: title => {
    if (title.startsWith('◐') || title.startsWith('◑')) return 'working'
    if (title.startsWith('✳')) return 'waiting'
    return 'shell'
  },
  account: { configVar: 'CLAUDE_CONFIG_DIR' },
  trust: true,
  headless: prompt => ['-p', prompt],
  mod: true,
  cloud: target => ['--cloud', target],
  instructions: 'CLAUDE.md',
  update: ['update'],
  // `<config folder>/projects/<the folder's path, every other character a dash>/<session id>.jsonl`.
  // The project folder isn't worked out from the session's folder (a `-w` session's is a worktree
  // Claude made): every project folder is looked in for the id.
  transcript: {
    home: { dir: '.claude', envVar: 'CLAUDE_CONFIG_DIR' },
    folder: 'projects',
    depth: 1,
    isFile: (name, sessionId) => name === `${sessionId}.jsonl`,
    parser: claudeTranscriptParser,
  },
  modeOnScreen: readClaudeMode,
  suggestionOnScreen: readClaudeSuggestion,
  // Claude Code (2.1.332) takes each line of a paste that is an image file's path, spaces and all,
  // as an image of the message. A path pasted on its own, then the text, comes out the same, but
  // an Enter in the same write as the paste is lost while it reads the files (`Pasting…`).
  imagePaste: (text, paths) => pasteText([text, ...paths].filter(Boolean).join('\n')),
  // Claude Code (2.1.332) writes a `popAll` queue operation on an Esc mid-turn, the queued texts
  // back in its box, joined by line ends, for the next Enter.
  sendQueuedNow: true,
}

/** Each folder as its own `--add-dir`, for a CLI whose flag takes one folder and repeats. */
function eachDir(dirs: (string | undefined)[]): string[] {
  return dirs.flatMap(d => (d ? ['--add-dir', d] : []))
}

/**
 * The folders of `dirs` Antigravity can be handed without losing the one it starts in: agy sorts
 * its workspaces by path and makes the first one primary, its working directory included, whatever
 * folder it was started in (tried with 1.5.28: a board folder at `/p/Cork-board` took over a session
 * started in `/p/corkboard`). A folder that sorts before the start folder is left out; the session
 * still reaches it by the path its prompt names, asking before it writes there.
 */
export function agyDirs(cwd: string | undefined, dirs: string[]): string[] {
  return cwd ? dirs.filter(d => !(d < cwd)) : dirs
}

/**
 * Antigravity's CLI (`agy`, read from 1.5.28). It takes the prompt with `-i` (an interactive session
 * that starts with it) and each folder with its own `--add-dir`. It can't be given a session id or
 * a name: it writes `conversations/<uuid>.db` as it starts, which the app watches for
 * (src/main/sessionfind.ts), and `--conversation <uuid>` opens it again. No MCP server for one
 * session: `--settings` refuses `mcpServers`, and `agy mcp add` writes the user's own config, so its
 * prompt gives the file rules. It sets no terminal title, keeps one login in `~/.gemini` (no folder
 * to point elsewhere), asks its own trust question for the folder it starts in, and reads
 * `AGENTS.md` (and `GEMINI.md`).
 */
export const ANTIGRAVITY: AgentDefinition = {
  id: 'agy',
  name: 'Antigravity',
  mark: 'A',
  bin: 'agy',
  binVar: 'CORKBOARD_AGY_BIN',
  start: o => [o.bin, ...eachDir(agyDirs(o.cwd, [o.boardDir, ...(o.dirs ?? [])])), '-i', o.prompt],
  sessionId: 'found',
  resume: o => [o.bin, ...eachDir(agyDirs(o.cwd, o.dirs ?? [])), '--conversation', o.sessionId],
  headless: prompt => ['-p', prompt],
  instructions: 'AGENTS.md',
}

/** The name the app's MCP server goes by in a session's config (`MCP_NAME` in src/main/mcp.ts). */
const MCP_SERVER = 'corkboard'
/** The variable a Codex session reads the server's token from: the token never goes into an argv. */
export const CODEX_TOKEN_VAR = 'CORKBOARD_MCP_TOKEN'

/**
 * Codex's folders, with the sandbox that lets it write them: in a folder Codex doesn't trust yet its
 * sandbox is read-only, which refuses every `--add-dir` ("the effective permissions do not allow
 * additional writable roots") and stops the session before it starts. `workspace-write` is what a
 * trusted folder gets by default; Codex still asks its own trust question first.
 */
function codexDirs(dirs: string[]): string[] {
  return dirs.length ? ['--sandbox', 'workspace-write', ...eachDir(dirs)] : []
}

/** The `-c` overrides that hand Codex the app's MCP server for one session, its config untouched. */
function codexMcp(mcp?: SessionMcp): string[] {
  if (!mcp) return []
  return [
    '-c', `mcp_servers.${MCP_SERVER}.url=${JSON.stringify(mcp.url)}`,
    '-c', `mcp_servers.${MCP_SERVER}.bearer_token_env_var=${JSON.stringify(CODEX_TOKEN_VAR)}`,
  ]
}

/**
 * OpenAI's Codex CLI (read from 0.176.0). The prompt is its last argument, each folder has its
 * own `--add-dir`, and `codex resume <id>` opens a session again, with the same options. The MCP
 * server goes in as two `-c` overrides of one session's config (its URL, and the variable holding
 * the token, which the session's environment gets), so the user's `config.toml` is never written.
 * It can't be given a session id or a name: it writes `sessions/<y>/<m>/<d>/rollout-…-<uuid>.jsonl`
 * as it starts, whose first line names the folder it runs in, which the app watches for
 * (src/main/sessionfind.ts); the same rollout is the session's transcript for the rich view
 * (src/shared/codextranscript.ts). Its title is a braille spinner while it works, the folder's name (and
 * the thread's) once it waits, and empty once it quits. Its config folder is `CODEX_HOME`, not
 * wired to a work account yet; it asks its own trust question for the folder it starts in, has a
 * `--cloud` of its own that isn't offered, and reads `AGENTS.md`.
 */
export const CODEX: AgentDefinition = {
  id: 'codex',
  name: 'Codex',
  mark: 'C',
  bin: 'codex',
  binVar: 'CORKBOARD_CODEX_BIN',
  start: o => [o.bin, ...codexDirs([o.boardDir, ...(o.dirs ?? [])]), ...codexMcp(o.mcp), o.prompt],
  sessionId: 'found',
  resume: o => [o.bin, 'resume', ...codexDirs(o.dirs ?? []), ...codexMcp(o.mcp), o.sessionId],
  mcp: true,
  mcpEnv: mcp => ({ [CODEX_TOKEN_VAR]: mcp.token }),
  titleStatus: title => {
    if (!title) return 'shell'
    const first = title.codePointAt(0) ?? 0
    return first >= 0x2800 && first <= 0x28ff ? 'working' : 'waiting'
  },
  headless: prompt => ['exec', prompt],
  instructions: 'AGENTS.md',
  // Codex (0.176.0) takes a paste that is one image file's path as an image of the message, quoted
  // when it has a space; a path among other lines of a paste stays text.
  imagePaste: (text, paths) => [...paths.map(p => pasteText(/\s/.test(p) ? `"${p}"` : p)), text ? pasteText(text) : ''].join(''),
  // The rollout is the session's transcript: `<CODEX_HOME>/sessions/<y>/<m>/<d>/rollout-<time>-<id>.jsonl`,
  // the id being the one the app found it by.
  transcript: {
    home: { dir: '.codex', envVar: 'CODEX_HOME' },
    folder: 'sessions',
    depth: 3,
    isFile: (name, sessionId) => name.startsWith('rollout-') && name.endsWith(`-${sessionId}.jsonl`),
    parser: codexTranscriptParser,
  },
}

export const AGENTS: AgentDefinition[] = [CLAUDE_CODE, ANTIGRAVITY, CODEX]

/** An agent by id; an unknown one, or none (a session an older build recorded), is Claude Code. */
export function agentOf(id?: string): AgentDefinition {
  return AGENTS.find(a => a.id === id) ?? CLAUDE_CODE
}

/** The program an agent runs as: its test seam's stand-in when one is set, else its own name. */
export function agentBin(agent: AgentDefinition, env: Record<string, string | undefined>): string {
  return env[agent.binVar] || agent.bin
}

/**
 * The agent a project's session runs: the one asked for (a menu's choice), else the project's own
 * on this machine, else the app's default, else Claude Code.
 */
export function chosenAgent(
  config: Pick<AppConfig, 'defaultAgent' | 'projectAgents'> | undefined,
  projectId: string,
  asked?: string,
): AgentDefinition {
  return agentOf(asked ?? config?.projectAgents?.[projectId] ?? config?.defaultAgent)
}

/** One thing an agent can or can't do, as the settings' Agents page shows it: a chip, struck when off. */
export type AgentCapability = { key: string; label: string; on: boolean }

/**
 * What an agent's definition lets the app do with it, read from the fields it fills in: the
 * settings show each as a chip, struck through where the field is missing and the feature is off.
 */
export function agentCapabilities(agent: AgentDefinition): AgentCapability[] {
  const status = agent.mod
    ? 'Status from the companion mod'
    : agent.titleStatus
      ? 'Status from its terminal title'
      : 'No status of its own'
  return [
    { key: 'resume', label: agent.resume ? 'Resume from the card' : 'No resume', on: !!agent.resume },
    { key: 'status', label: status, on: !!(agent.mod || agent.titleStatus) },
    { key: 'mcp', label: agent.mcp ? 'Board tools' : 'No board tools', on: !!agent.mcp },
    { key: 'account', label: agent.account ? 'A work account' : 'One account', on: !!agent.account },
    { key: 'headless', label: agent.headless ? 'Theme suggestions' : 'No theme suggestions', on: !!agent.headless },
    { key: 'cloud', label: agent.cloud ? 'Cloud sessions' : 'No cloud sessions', on: !!agent.cloud },
    { key: 'transcript', label: agent.transcript ? 'Rich view' : 'No rich view', on: !!agent.transcript },
  ]
}

/** The instructions files the given agents read, each once, in the agents' order. */
export function instructionsFiles(agents: AgentDefinition[]): string[] {
  return [...new Set(agents.map(a => a.instructions))]
}
