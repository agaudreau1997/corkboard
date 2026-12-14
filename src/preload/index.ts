import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { CorkboardApi } from '@shared/api'

const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args)

function subscribe<A extends unknown[]>(channel: string, cb: (...args: A) => void): () => void {
  const listener = (_event: IpcRendererEvent, ...args: unknown[]) => cb(...(args as A))
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: CorkboardApi = {
  config: {
    get: () => invoke('config:get'),
    setCodeRepo: (boardPath, repo) => invoke('config:setCodeRepo', boardPath, repo),
    pickFolder: title => invoke('config:pickFolder', title),
    pickFile: title => invoke('config:pickFile', title),
    setNotify: notify => invoke('config:setNotify', notify),
    tryNotify: command => invoke('config:tryNotify', command),
    setOrder: patch => invoke('config:setOrder', patch),
    setWorkClaudeDir: dir => invoke('config:setWorkClaudeDir', dir),
    setDefaultAgent: id => invoke('config:setDefaultAgent', id),
    setProjectAgent: (projectId, id) => invoke('config:setProjectAgent', projectId, id),
  },
  agents: {
    list: fresh => invoke('agents:list', fresh),
    update: (id, boardPath) => invoke('agents:update', id, boardPath),
  },
  projects: {
    list: () => invoke('projects:list'),
    add: opts => invoke('projects:add', opts),
    update: (id, patch) => invoke('projects:update', id, patch),
    setTheme: (id, theme) => invoke('projects:setTheme', id, theme),
    setSettings: (id, patch) => invoke('projects:setSettings', id, patch),
    suggestTheme: id => invoke('projects:suggestTheme', id),
    addGuide: id => invoke('projects:addGuide', id),
    archive: id => invoke('projects:archive', id),
    dismissRenumbered: id => invoke('projects:dismissRenumbered', id),
    remove: id => invoke('projects:remove', id),
    pickFolder: title => invoke('projects:pickFolder', title),
    hasBoards: boardRoot => invoke('projects:hasBoards', boardRoot),
  },
  boards: {
    load: path => invoke('boards:load', path),
    create: (parent, title, key) => invoke('boards:create', parent, title, key),
    updateMeta: (path, patch) => invoke('boards:updateMeta', path, patch),
    archive: (path, archived) => invoke('boards:archive', path, archived),
    remove: (path, force) => invoke('boards:remove', path, force),
    moveToProject: (path, projectId) => invoke('boards:moveToProject', path, projectId),
    moveInto: (path, into) => invoke('boards:moveInto', path, into),
    index: () => invoke('boards:index'),
  },
  cards: {
    create: (boardPath, fields) => invoke('cards:create', boardPath, fields),
    update: (boardPath, id, patch) => invoke('cards:update', boardPath, id, patch),
    updateMany: (boardPath, patches) => invoke('cards:updateMany', boardPath, patches),
    move: (fromPath, id, toPath, list, pos) => invoke('cards:move', fromPath, id, toPath, list, pos),
    duplicate: (boardPath, id) => invoke('cards:duplicate', boardPath, id),
    filePath: (boardPath, id) => invoke('cards:filePath', boardPath, id),
    addImage: (boardPath, id, bytes) => invoke('cards:addImage', boardPath, id, bytes),
  },
  lists: {
    move: (fromPath, listId, toPath) => invoke('lists:move', fromPath, listId, toPath),
  },
  sync: {
    now: projectId => invoke('sync:now', projectId),
  },
  claude: {
    info: () => invoke('claude:info'),
    update: boardPath => invoke('claude:update', boardPath),
    accounts: () => invoke('claude:accounts'),
    signIn: dir => invoke('claude:signIn', dir),
  },
  updates: {
    status: () => invoke('updates:status'),
    check: () => invoke('updates:check'),
    install: () => invoke('updates:install'),
  },
  clipboard: {
    write: text => ipcRenderer.send('clipboard:write', text),
    read: () => invoke('clipboard:read'),
  },
  map: {
    save: (boardPath, map) => invoke('map:save', boardPath, map),
  },
  changes: {
    watch: info => invoke('changes:watch', info),
    texts: (info, dir, scope, file, from) => invoke('changes:texts', info, dir, scope, file, from),
  },
  files: {
    roots: target => invoke('files:roots', target),
    list: dir => invoke('files:list', dir),
    read: (dir, file) => invoke('files:read', dir, file),
    write: (dir, file, text) => invoke('files:write', dir, file, text),
    grep: (dir, query, opts) => invoke('files:grep', dir, query, opts),
    watch: files => invoke('files:watch', files),
    unsaved: count => ipcRenderer.send('files:unsaved', count),
  },
  git: {
    cardCommits: boardPath => invoke('git:cardCommits', boardPath),
    commitFiles: (boardPath, sha, repo) => invoke('git:commitFiles', boardPath, sha, repo),
    commitBoardNow: () => invoke('git:commitBoardNow'),
    watchRepo: boardPath => invoke('git:watchRepo', boardPath),
    push: (boardPath, repo) => invoke('git:push', boardPath, repo),
    pull: (boardPath, repo) => invoke('git:pull', boardPath, repo),
    history: (boardPath, repo, skip) => invoke('git:history', boardPath, repo, skip),
    commitChanges: (boardPath, repo, sha) => invoke('git:commitChanges', boardPath, repo, sha),
    commitTexts: (boardPath, repo, sha, file, from) => invoke('git:commitTexts', boardPath, repo, sha, file, from),
    branches: (boardPath, repo) => invoke('git:branches', boardPath, repo),
    switchBranch: (boardPath, repo, branch, how) => invoke('git:switch', boardPath, repo, branch, how),
  },
  pty: {
    create: opts => invoke('pty:create', opts),
    write: (id, data) => ipcRenderer.send('pty:write', id, data),
    resize: (id, cols, rows) => ipcRenderer.send('pty:resize', id, cols, rows),
    kill: id => ipcRenderer.send('pty:kill', id),
    list: () => invoke('pty:list'),
    running: id => invoke('pty:running', id),
    popOut: info => invoke('pty:popOut', info),
    dock: id => invoke('pty:dock', id),
    attach: id => invoke('pty:attach', id),
    show: id => invoke('pty:show', id),
  },
  transcript: {
    watch: (sessionId, agent) => invoke('transcript:watch', sessionId, agent),
    unwatch: sessionId => invoke('transcript:unwatch', sessionId),
  },
  attachments: {
    save: bytes => invoke('attachments:save', bytes),
  },
  windows: {
    popOutProject: place => invoke('windows:popOutProject', place),
    dockProject: id => invoke('windows:dockProject', id),
    raiseProject: id => invoke('windows:raiseProject', id),
    projects: () => invoke('windows:projects'),
    moved: place => ipcRenderer.send('windows:moved', place),
    show: (boardPath, opts) => invoke('windows:show', boardPath, opts),
    layout: change => ipcRenderer.send('windows:layout', change),
  },
  run: {
    start: (boardPath, repo) => invoke('run:start', boardPath, repo),
    stop: (boardPath, repo) => invoke('run:stop', boardPath, repo),
  },
  tackle: {
    start: req => invoke('tackle:start', req),
    prompt: req => invoke('tackle:prompt', req),
    resume: (boardPath, ref) => invoke('tackle:resume', boardPath, ref),
    untrusted: req => invoke('tackle:untrusted', req),
    resumeUntrusted: (boardPath, ref) => invoke('tackle:resumeUntrusted', boardPath, ref),
    trust: (boardPath, dir, sessionId) => invoke('tackle:trust', boardPath, dir, sessionId),
  },
  shell: {
    openExternal: url => ipcRenderer.send('shell:openExternal', url),
    openPath: path => ipcRenderer.send('shell:openPath', path),
  },
  on: {
    delta: cb => subscribe('board:delta', cb),
    treeChanged: cb => subscribe('boards:treeChanged', cb),
    boardMoved: cb => subscribe('boards:moved', cb),
    boardCommitted: cb => subscribe('git:boardCommitted', cb),
    syncStatus: cb => subscribe('sync:status', cb),
    ptyCreated: cb => subscribe('pty:created', cb),
    ptyData: cb => subscribe('pty:data', cb),
    ptyExit: cb => subscribe('pty:exit', cb),
    ptyStatus: cb => subscribe('pty:status', cb),
    ptyUpdated: cb => subscribe('pty:updated', cb),
    ptyShow: cb => subscribe('pty:show', cb),
    ptyDocked: cb => subscribe('pty:docked', cb),
    ptySeen: cb => subscribe('pty:seen', cb),
    showCard: cb => subscribe('card:show', cb),
    projectDocked: cb => subscribe('project:docked', cb),
    updateStatus: cb => subscribe('updates:changed', cb),
    navigate: cb => subscribe('nav:step', cb),
    layoutChanged: cb => subscribe('layout:changed', cb),
    repoStatus: cb => subscribe('git:repoStatus', cb),
    transcript: cb => subscribe('transcript:update', cb),
    changes: cb => subscribe('changes:changed', cb),
    fileChanged: cb => subscribe('files:changed', cb),
  },
}

contextBridge.exposeInMainWorld('corkboard', api)
