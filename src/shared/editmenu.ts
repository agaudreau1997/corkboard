// The native menu of a right-click that none of the app's own menus took: in a text box, in text
// that can be selected (the conversation view, a card's description), or on a link. Electron
// shows no menu of its own there, so without this a right-click did nothing at all.
//
// The items are worked out here from what Chromium says about the spot clicked, as plain data, and
// the main process builds the Menu from them. Each edit item is an Electron role, so it goes to the
// page as the browser's own command would: a CodeMirror editor takes the cut, the paste and the
// undo through its usual input events, and its history stays whole.

/** What the menu reads from Electron's `context-menu` params. */
export type EditMenuParams = {
  isEditable: boolean
  selectionText: string
  linkURL: string
  misspelledWord: string
  dictionarySuggestions: string[]
  editFlags: {
    canUndo: boolean
    canRedo: boolean
    canCut: boolean
    canCopy: boolean
    canPaste: boolean
    canSelectAll: boolean
  }
}

export type EditMenuItem =
  | { type: 'separator' }
  | { role: 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll'; label: string; enabled: boolean }
  | { action: 'replaceMisspelling'; word: string; label: string }
  | { action: 'learnSpelling'; word: string; label: string }
  | { action: 'copyLink'; url: string; label: string }

/** The items of the native menu for a right-click; none on a spot with no text and no link. */
export function editMenuItems(p: EditMenuParams): EditMenuItem[] {
  const groups: EditMenuItem[][] = []
  if (p.isEditable && p.misspelledWord) {
    const fixes: EditMenuItem[] = p.dictionarySuggestions
      .slice(0, 5)
      .map(word => ({ action: 'replaceMisspelling', word, label: word }))
    fixes.push({ action: 'learnSpelling', word: p.misspelledWord, label: 'Add to dictionary' })
    groups.push(fixes)
  }
  if (/^(https?|mailto):/.test(p.linkURL)) {
    groups.push([{ action: 'copyLink', url: p.linkURL, label: p.linkURL.startsWith('mailto:') ? 'Copy email address' : 'Copy link' }])
  }
  const f = p.editFlags
  if (p.isEditable) {
    groups.push([
      { role: 'undo', label: 'Undo', enabled: f.canUndo },
      { role: 'redo', label: 'Redo', enabled: f.canRedo },
    ])
    groups.push([
      { role: 'cut', label: 'Cut', enabled: f.canCut },
      { role: 'copy', label: 'Copy', enabled: f.canCopy },
      { role: 'paste', label: 'Paste', enabled: f.canPaste },
    ])
    groups.push([{ role: 'selectAll', label: 'Select all', enabled: f.canSelectAll }])
  } else if (p.selectionText.trim()) {
    // Outside a text box, Select all would take the whole window (the sidebar, the tabs, every
    // card), which no one wants copied, so selected text only offers Copy.
    groups.push([{ role: 'copy', label: 'Copy', enabled: true }])
  }
  return groups.flatMap((g, i) => (i ? [{ type: 'separator' } as EditMenuItem, ...g] : g))
}
