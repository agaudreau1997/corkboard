import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_COLORS,
  isEmptyTheme,
  luminance,
  normalizeHex,
  ownTokens,
  SCHEME_PROPS,
  parseTheme,
  sheen,
  swatchColors,
  THEME_PRESETS,
  themePreview,
  themeText,
  themeTokens,
  TOKEN_NAMES,
} from '@shared/theme'

/** The stylesheet's own token values, from `:root` in styles.css. */
function stylesheetTokens(): Record<string, string> {
  const css = readFileSync(path.join(__dirname, '../src/renderer/src/styles.css'), 'utf8')
  const root = /:root\s*\{([^}]*)\}/.exec(css)![1]
  return Object.fromEntries([...root.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map(m => [m[1], m[2].toLowerCase()]))
}

const channels = (hex: string) => [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16))

describe('theme.json', () => {
  it('reads the colours it knows, normalised, and leaves out the rest', () => {
    const theme = parseTheme(
      JSON.stringify({
        name: ' Cork ',
        colors: { background: '#ABC', accent: '#D9A46C', text: 'red', glow: '#ffffff', link: 12 },
        tokens: { '--panel': '#16161D', '--nope': '#000000', '--bg-2': 'blue' },
        fonts: { body: 'VGA16' },
      }),
    )
    expect(theme).toEqual({
      name: 'Cork',
      colors: { background: '#aabbcc', accent: '#d9a46c' },
      tokens: { '--panel': '#16161d' },
    })
    expect(parseTheme('{"colors": {')).toBeUndefined()
    expect(parseTheme('[]')).toBeUndefined()
    expect(parseTheme('{}')).toEqual({ colors: {} })
  })

  it('writes the known keys in a fixed order and keeps the ones it does not know', () => {
    const previous = `${JSON.stringify(
      {
        fonts: { body: 'VGA16' },
        colors: { glow: '#ffffff', accent: '#000000' },
        tokens: { '--panel': '#000000', '--radius-px': 0 },
        name: 'Old',
      },
      null,
      2,
    )}\n`
    const text = themeText(
      { name: 'Deus', colors: { accent: '#D89A30', background: '#0e0e12' }, tokens: { '--panel': '#16161d' } },
      previous,
    )
    expect(JSON.parse(text)).toEqual({
      name: 'Deus',
      colors: { background: '#0e0e12', accent: '#d89a30', glow: '#ffffff' },
      tokens: { '--panel': '#16161d', '--radius-px': 0 },
      fonts: { body: 'VGA16' },
    })
    expect(Object.keys(JSON.parse(text))).toEqual(['name', 'colors', 'tokens', 'fonts'])
    expect(Object.keys(JSON.parse(text).colors)).toEqual(['background', 'accent', 'glow'])
    // What it writes reads back as the same theme, and writing that again changes nothing.
    expect(themeText(parseTheme(text)!, text)).toBe(text)
    expect(themeText({ colors: { text: '#fff' } })).toBe('{\n  "colors": {\n    "text": "#ffffff"\n  }\n}\n')
  })

  it('normalises hex colours', () => {
    expect(normalizeHex('#ABC')).toBe('#aabbcc')
    expect(normalizeHex(' #D9a46C ')).toBe('#d9a46c')
    expect(normalizeHex('#abcd')).toBeUndefined()
    expect(normalizeHex('d9a46c')).toBeUndefined()
    expect(normalizeHex(undefined)).toBeUndefined()
  })
})

describe('theme tokens', () => {
  it('sets nothing for an empty theme', () => {
    expect(themeTokens(undefined)).toEqual({})
    expect(themeTokens({ colors: {} })).toEqual({})
    expect(themeTokens({ colors: { accent: 'nope' } })).toEqual({})
    expect(isEmptyTheme({ name: 'Nameless', colors: {} })).toBe(true)
    expect(isEmptyTheme({ colors: {}, tokens: { '--panel': '#16161d' } })).toBe(false)
  })

  it('only touches the tokens made from the colours a theme sets', () => {
    const tokens = themeTokens({ colors: { accent: '#5ec4d6' } })
    expect(Object.keys(tokens).sort()).toEqual(
      ['--accent', '--accent-hover', '--accent-ink', '--select-bg', '--select-line'].sort(),
    )
    expect(tokens['--accent']).toBe('#5ec4d6')
    // No background or text: the greys and the page's colour scheme stay the stylesheet's.
    expect(tokens['--bg']).toBeUndefined()
    expect(tokens['color-scheme']).toBeUndefined()
  })

  it('mixes the stylesheet own shades back out of its own colours', () => {
    // A theme of the default colours looks like no theme: every token it sets lands within a
    // few steps of the value styles.css gives it (the selection's border, a hand-picked browner
    // gold, furthest), so the fractions in theme.ts stay calibrated.
    const css = stylesheetTokens()
    const tokens = themeTokens({ colors: { ...DEFAULT_COLORS } })
    for (const name of TOKEN_NAMES) {
      expect(css[name], `${name} in styles.css`).toBeDefined()
      const off = channels(tokens[name]).map((v, i) => Math.abs(v - channels(css[name])[i]))
      expect(Math.max(...off), `${name}: ${tokens[name]} vs ${css[name]}`).toBeLessThanOrEqual(14)
    }
    expect(tokens['color-scheme']).toBe('dark')
  })

  it('paints the app in neutral greys where no theme says otherwise', () => {
    // The window's own shades are greys without a hue (only the accent and the status colours
    // have one), so the default reads like most apps rather than tinted blue.
    const css = stylesheetTokens()
    const greys = ['--bg', '--bg-2', '--bg-3', '--panel', '--column', '--card', '--card-hover', '--line', '--line-2', '--text', '--text-2', '--muted', '--hover', '--scrollbar', '--term-bg']
    for (const name of [...greys.map(n => css[n]), DEFAULT_COLORS.background, DEFAULT_COLORS.surface, DEFAULT_COLORS.line, DEFAULT_COLORS.text]) {
      const [r, g, b] = channels(name)
      expect(Math.max(r, g, b) - Math.min(r, g, b), name).toBe(0)
    }
  })

  it('makes a light theme light, keeping the terminals dark', () => {
    const paper = THEME_PRESETS.find(p => p.name === 'Paper')!
    const tokens = themeTokens(paper)
    expect(tokens['color-scheme']).toBe('light')
    expect(tokens['--term-bg']).toBe('#111111')
    // The code repos' colour edges darken with it, so they still stand out from the background.
    expect(luminance(tokens['--repo-edge'])).toBeLessThan(luminance(themeTokens({ colors: { ...DEFAULT_COLORS } })['--repo-edge']))
    expect(luminance(tokens['--bg-3'])).toBeLessThan(luminance(tokens['--bg']))
    // Text on the accent reads: dark on a light accent, light on a dark one.
    expect(luminance(themeTokens({ colors: { accent: '#f0c674' } })['--accent-ink'])).toBeLessThan(0.05)
    expect(luminance(themeTokens({ colors: { accent: '#4a2f60' } })['--accent-ink'])).toBeGreaterThan(0.6)
  })

  it('sinks a card being edited below the cards at rest, under every preset', () => {
    const css = stylesheetTokens()
    expect(luminance(css['--card-edit'])).toBeLessThan(luminance(css['--card']))
    for (const preset of THEME_PRESETS) {
      const tokens = { ...css, ...themeTokens(preset) }
      const edit = luminance(tokens['--card-edit'])
      expect(edit, `${preset.name}: --card-edit under --card`).toBeLessThan(luminance(tokens['--card']))
      // Lighter than the column on a light theme, darker on a dark one: the field is off the card.
      expect(tokens['--card-edit'], preset.name).not.toBe(tokens['--column'])
    }
  })

  it('lights the surfaces from above under every preset, more strongly on a light one', () => {
    // The stylesheet's own sheen is the one a dark theme sets.
    const css = readFileSync(path.join(__dirname, '../src/renderer/src/styles.css'), 'utf8')
    const root = /:root\s*\{([^}]*)\}/.exec(css)![1]
    expect(/--sheen:\s*([^;]+);/.exec(root)?.[1].trim()).toBe(sheen(false))
    expect(themeTokens({ colors: { ...DEFAULT_COLORS } })['--sheen']).toBe(sheen(false))
    for (const preset of THEME_PRESETS) {
      const tokens = themeTokens(preset)
      expect(tokens['--sheen'], preset.name).toBe(sheen(tokens['color-scheme'] === 'light'))
    }
    expect(themeTokens(THEME_PRESETS.find(p => p.name === 'Paper'))['--sheen']).toBe(sheen(true))
    const alpha = (value: string) => Number(/\/\s*([\d.]+)%/.exec(value)![1])
    expect(alpha(sheen(true))).toBeGreaterThan(alpha(sheen(false)))
    // A theme of the accent alone leaves the sheen to the stylesheet, as it does the greys.
    expect(themeTokens({ colors: { accent: '#5ec4d6' } })['--sheen']).toBeUndefined()
  })

  it('lets a theme pin exact tokens over what its colours mix', () => {
    const tokens = themeTokens({ colors: { background: '#0e0e12' }, tokens: { '--panel': '#16161d', '--made-up': '#ffffff' } })
    expect(tokens['--panel']).toBe('#16161d')
    expect(tokens['--bg']).toBe('#0e0e12')
    expect(tokens['--made-up']).toBeUndefined()
  })

  it('gives every preset a name and colours it can parse back', () => {
    for (const preset of THEME_PRESETS) {
      expect(preset.name).toBeTruthy()
      expect(parseTheme(themeText(preset))).toEqual(preset)
    }
  })
})

describe('a theme’s swatch', () => {
  it('shows its background, cards and accent as the theme paints them, the app’s where unset', () => {
    expect(swatchColors(null)).toEqual([DEFAULT_COLORS.background, DEFAULT_COLORS.surface, DEFAULT_COLORS.accent])
    // An unset card colour shows what the background and text mix to, as the cards do.
    const [, cards, accent] = swatchColors({ colors: { background: '#ffffff', text: '#000000' } })
    expect(cards).toBe(themeTokens({ colors: { background: '#ffffff', text: '#000000' } })['--card'])
    expect(accent).toBe(DEFAULT_COLORS.accent)
  })
})

describe('a theme’s tile in the settings', () => {
  it('previews no theme in the stylesheet’s own colours', () => {
    const css = stylesheetTokens()
    const preview = themePreview(null)
    for (const [key, name] of [['bg', '--bg'], ['panel', '--panel'], ['column', '--column'], ['card', '--card'], ['accent', '--accent']] as const) {
      const off = channels(preview[key]).map((v, i) => Math.abs(v - channels(css[name])[i]))
      expect(Math.max(...off), `${key}: ${preview[key]} vs ${css[name]}`).toBeLessThanOrEqual(14)
    }
  })

  it('previews a preset in its colours, and the app’s where it sets none', () => {
    const cork = THEME_PRESETS.find(p => p.name === 'Cork')!
    expect(themePreview(cork)).toMatchObject({ bg: '#1f1610', card: '#3a2a1e', accent: '#d9a46c' })
    expect(themePreview({ colors: { accent: '#ff0000' } })).toEqual({ ...themePreview(null), accent: '#ff0000' })
  })

  it("gives an element every token, the theme's over the app's own, for a tab row in its colours", () => {
    const app: Record<string, string> = { ...stylesheetTokens(), 'color-scheme': 'dark', '--sheen': sheen(false) }
    const plain = ownTokens(null, app)
    expect(Object.keys(plain).sort()).toEqual([...TOKEN_NAMES, ...SCHEME_PROPS].sort())
    const accent = ownTokens({ colors: { accent: '#ff0000' } }, app)
    expect(accent['--accent']).toBe('#ff0000')
    // What the theme leaves unset is the app's, not that of the window's project.
    expect(accent['--bg']).toBe(app['--bg'])
    expect(ownTokens(THEME_PRESETS.find(p => p.name === 'Paper'), app)['color-scheme']).toBe('light')
  })
})
