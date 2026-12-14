import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { EDITOR_TOKENS, editorTheme, isLight, toHex } from '../src/shared/editortheme'

describe('toHex', () => {
  it('reads the colours getComputedStyle gives', () => {
    expect(toHex('rgb(21, 23, 28)')).toBe('#15171c')
    expect(toHex('rgba(255, 255, 255, 0.5)')).toBe('#ffffff80')
    expect(toHex('rgb(255 255 255 / 50%)')).toBe('#ffffff80')
    expect(toHex('rgba(1, 2, 3, 1)')).toBe('#010203')
    expect(toHex('color(srgb 1 0 0.5)')).toBe('#ff0080')
    expect(toHex('#ABC')).toBe('#aabbcc')
    expect(toHex('#15171c')).toBe('#15171c')
  })

  it('gives up on anything else', () => {
    expect(toHex('var(--bg)')).toBeUndefined()
    expect(toHex('')).toBeUndefined()
  })
})

describe('editorTheme', () => {
  it('takes the dark base on a dark background and the light one on a light one', () => {
    expect(isLight('#15171c')).toBe(false)
    expect(isLight('#f4f1ea')).toBe(true)
    expect(editorTheme({ bg: '#15171c' }).base).toBe('vs-dark')
    expect(editorTheme({ bg: '#f4f1ea' }).base).toBe('vs')
  })

  it('paints the editor and its syntax from the tokens', () => {
    const theme = editorTheme({ bg: '#101010', text: '#eeeeee', accent: '#f0c674', purple: '#c49cf0', 'diff-add': '#1d2d2a' })
    expect(theme.colors['editor.background']).toBe('#101010')
    expect(theme.colors['editor.foreground']).toBe('#eeeeee')
    expect(theme.colors['editorCursor.foreground']).toBe('#f0c674')
    expect(theme.colors['editor.selectionBackground']).toMatch(/^#f0c674[0-9a-f]{2}$/)
    expect(theme.colors['diffEditor.insertedLineBackground']).toBe('#1d2d2a')
    expect(theme.rules.find(r => r.token === 'keyword')?.foreground).toBe('c49cf0')
  })

  it('leaves out what a missing token would set', () => {
    const theme = editorTheme({ bg: '#101010' })
    expect(theme.colors['editor.foreground']).toBeUndefined()
    expect(theme.rules.find(r => r.token === 'keyword')).toBeUndefined()
  })

  it("reads only tokens the stylesheet's :root has", () => {
    const css = readFileSync(new URL('../src/renderer/src/styles.css', import.meta.url), 'utf8')
    const root = /:root\s*{([^}]*)}/.exec(css)![1]
    for (const token of EDITOR_TOKENS) expect(root, token).toContain(`--${token}:`)
  })
})
