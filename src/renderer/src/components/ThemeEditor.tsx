// A project's colours as the settings window's Colours section edits them: a tile per theme, each
// a small window in that theme's colours, and a field per base colour. Both hand the edited theme
// back; the window keeps it, shows it on the whole window, and writes it on Save.

import { useEffect, useState } from 'react'
import {
  isEmptyTheme,
  normalizeHex,
  shownColor,
  swatchColors,
  THEME_COLORS,
  THEME_PRESETS,
  themePreview,
} from '@shared/theme'
import type { ProjectTheme, ThemeColor } from '@shared/types'

/** A theme in small: its background, its cards and its accent. */
export function ThemeSwatch({ theme, title }: { theme: ProjectTheme | null | undefined; title?: string }) {
  return (
    <span className="theme-swatch" title={title} aria-hidden={!title}>
      {swatchColors(theme).map((color, i) => (
        <i key={i} style={{ background: color }} />
      ))}
    </span>
  )
}

const sameColors = (a: ProjectTheme, b: ProjectTheme) =>
  THEME_COLORS.every(({ key }) => normalizeHex(a.colors[key]) === normalizeHex(b.colors[key]))

/**
 * One theme's tile: a window in small (its side panel, a column, a card, the accent), drawn in the
 * theme's own colours, which are the theme's data rather than the window's.
 */
function ThemeTile({ theme, name, on, onPick }: { theme: ProjectTheme | null; name: string; on: boolean; onPick: () => void }) {
  const v = themePreview(theme)
  return (
    <button type="button" className={`theme-tile${on ? ' on' : ''}`} aria-pressed={on} onClick={onPick}>
      <span className="theme-preview" style={{ background: v.bg }} aria-hidden="true">
        <i style={{ background: v.panel }} />
        <span>
          <i style={{ background: v.column }} />
          <i style={{ background: v.card }} />
          <i style={{ background: v.accent }} />
        </span>
      </span>
      {name}
    </button>
  )
}

/** Picks a preset, or the app's own colours (`null`). */
export function ThemeTiles({ theme, onChange }: { theme: ProjectTheme | null; onChange: (theme: ProjectTheme | null) => void }) {
  const pinned = Object.keys(theme?.tokens ?? {}).length
  return (
    <div className="theme-tiles" role="group" aria-label="Themes">
      <ThemeTile theme={null} name="Default" on={isEmptyTheme(theme)} onPick={() => onChange(null)} />
      {THEME_PRESETS.map(preset => (
        <ThemeTile
          key={preset.name}
          theme={preset}
          name={preset.name!}
          on={!!theme && !pinned && sameColors(theme, preset)}
          onPick={() => onChange(preset)}
        />
      ))}
    </div>
  )
}

/** Sets each base colour; one left unset is mixed from the others. */
export function ThemeColors({ theme, onChange }: { theme: ProjectTheme | null; onChange: (theme: ProjectTheme | null) => void }) {
  const presetNames = new Set(THEME_PRESETS.map(p => p.name))
  const setColor = (key: ThemeColor, value: string | undefined) => {
    const colors = { ...theme?.colors }
    if (value) colors[key] = value
    else delete colors[key]
    // A preset changed by hand is no longer that preset; a name of your own stays.
    const name = theme?.name && !presetNames.has(theme.name) ? theme.name : undefined
    onChange({ ...theme, name, colors })
  }
  const pinned = Object.keys(theme?.tokens ?? {}).length
  return (
    <div className="theme-editor">
      <div className="theme-colors">
        {THEME_COLORS.map(({ key, label, hint }) => (
          <ColorField
            key={key}
            label={label}
            hint={hint}
            value={normalizeHex(theme?.colors[key])}
            shown={shownColor(theme, key)}
            onChange={value => setColor(key, value)}
          />
        ))}
      </div>
      {pinned > 0 && (
        <small className="muted">
          {theme?.name ?? 'This theme'} also pins {pinned} exact shade{pinned === 1 ? '' : 's'} (<code>tokens</code> in
          theme.json), over what these colours mix.{' '}
          <button type="button" className="link small" onClick={() => onChange({ ...theme!, tokens: undefined })}>
            Drop them
          </button>
        </small>
      )}
    </div>
  )
}

/** One base colour: a picker, its hex, and a reset when it is set. Unset, it shows what it mixes to. */
function ColorField({
  label,
  hint,
  value,
  shown,
  onChange,
}: {
  label: string
  hint: string
  value: string | undefined
  shown: string
  onChange: (value: string | undefined) => void
}) {
  const [text, setText] = useState(value ?? '')
  useEffect(() => setText(value ?? ''), [value])
  return (
    <div className={`theme-color${value ? '' : ' auto'}`} title={hint}>
      <input type="color" value={shown} aria-label={`${label} colour`} onChange={e => onChange(e.target.value)} />
      <span className="theme-color-label">{label}</span>
      <input
        className="mono"
        value={text}
        placeholder="auto"
        aria-label={`${label} hex`}
        spellCheck={false}
        onChange={e => {
          setText(e.target.value)
          const hex = normalizeHex(e.target.value)
          if (hex) onChange(hex)
          else if (!e.target.value.trim()) onChange(undefined)
        }}
        onBlur={() => setText(value ?? '')}
      />
      <button
        type="button"
        className="icon-button small"
        aria-label={`Reset ${label}`}
        title="Back to auto"
        disabled={!value}
        onClick={() => onChange(undefined)}
      >
        ×
      </button>
    </div>
  )
}
