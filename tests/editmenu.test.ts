import { describe, expect, it } from 'vitest'
import { type EditMenuParams, editMenuItems } from '../src/shared/editmenu'

const flags = { canUndo: false, canRedo: false, canCut: false, canCopy: false, canPaste: true, canSelectAll: true }
const at = (p: Partial<EditMenuParams>): EditMenuParams => ({
  isEditable: false,
  selectionText: '',
  linkURL: '',
  misspelledWord: '',
  dictionarySuggestions: [],
  editFlags: flags,
  ...p,
})
const labels = (p: Partial<EditMenuParams>) => editMenuItems(at(p)).map(i => ('label' in i ? i.label : '-'))

describe('editMenuItems', () => {
  it('offers nothing where there is no text and no link', () => {
    expect(editMenuItems(at({}))).toEqual([])
    expect(editMenuItems(at({ selectionText: '  \n' }))).toEqual([])
  })

  it('offers Copy alone on text selected outside a text box', () => {
    expect(editMenuItems(at({ selectionText: 'hello' }))).toEqual([{ role: 'copy', label: 'Copy', enabled: true }])
  })

  it('offers the edit commands in a text box, enabled as Chromium says', () => {
    expect(labels({ isEditable: true })).toEqual(['Undo', 'Redo', '-', 'Cut', 'Copy', 'Paste', '-', 'Select all'])
    const paste = editMenuItems(at({ isEditable: true })).find(i => 'role' in i && i.role === 'paste')
    const cut = editMenuItems(at({ isEditable: true })).find(i => 'role' in i && i.role === 'cut')
    expect(paste).toMatchObject({ enabled: true })
    expect(cut).toMatchObject({ enabled: false })
  })

  it('puts the spelling fixes first on a misspelled word', () => {
    const items = labels({ isEditable: true, misspelledWord: 'teh', dictionarySuggestions: ['the', 'ten', 'tea', 'tech', 'tel', 'tee'] })
    expect(items.slice(0, 7)).toEqual(['the', 'ten', 'tea', 'tech', 'tel', 'Add to dictionary', '-'])
  })

  it('ignores a misspelling outside a text box', () => {
    expect(labels({ selectionText: 'teh', misspelledWord: 'teh', dictionarySuggestions: ['the'] })).toEqual(['Copy'])
  })

  it('offers to copy a web link or an email address, not an app URL', () => {
    expect(labels({ linkURL: 'https://example.com' })).toEqual(['Copy link'])
    expect(labels({ linkURL: 'mailto:a@example.com' })).toEqual(['Copy email address'])
    expect(labels({ linkURL: 'file:///etc/passwd' })).toEqual([])
    expect(labels({ linkURL: 'https://example.com', selectionText: 'x' })).toEqual(['Copy link', '-', 'Copy'])
  })
})
