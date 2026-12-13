# Fox design tokens (source: src/styles/pos-tokens.css)

Use these CSS variables only. Never hardcode values.

## Colors
| Token | Light value | Use |
|---|---|---|
| `--color-primary` | store brand (default #C2410C) | the single primary action |
| `--color-on-primary` | #FFFFFF | text on primary |
| `--color-primary-hover` / `-active` / `-soft` | derived from primary | states, soft chip bg |
| `--color-bg` | #F8FAFC | page background |
| `--color-surface` | #FFFFFF | cards, panels |
| `--color-surface-muted` | #F1F5F9 | secondary panels, table headers |
| `--color-border` / `--color-border-strong` | #E2E8F0 / #CBD5E1 | dividers, inputs |
| `--color-text` | #0F172A | main text |
| `--color-text-muted` | #475569 | secondary text |
| `--color-text-disabled` | #94A3B8 | disabled |
| `--color-focus-ring` | #2563EB | `:focus-visible` outline |
| `--color-overlay` | rgb(15 23 42 / .5) | modal backdrop |
| `--color-inverse` / `--color-on-inverse` | #0F172A / #F8FAFC | dark chips, toasts |
| `--color-success` `-text` `-soft` | #16A34A / #15803D / 12% tint | success |
| `--color-danger` `-text` `-soft` | #DC2626 / #B91C1C / 10% tint | error, destructive |
| `--color-warning` `-text` `-soft` | #F59E0B / #B45309 / 14% tint | warning |
| `--color-info` `-text` `-soft` | #2563EB / #1D4ED8 / 12% tint | info |
| `--color-highlight` `-soft` | #7C3AED / 12% tint | chart/category only, not a status |
| `--pos-sector-accent` `-soft` `-line` | sector color | identity accents only |
| `--color-accent` `-soft` `-line` `-strong` | gold (#E0A21B family) | secondary accent: title underline, info banner (inventory/law pages) |

Status chips: background `-soft`, text `-text`, never raw hex.
Page scopes (`.inv-page`, `.legal-ds`, ...) set the warm/peach palette for bg/surface/text/border. Do not override those.
Dark theme is automatic through `[data-theme="dark"]` if you only use tokens.

## Typography
- Font: `--font-sans` (Cairo, Tajawal). Numbers (prices, totals, quantities): `--font-numeric` (Space Grotesk). Code: `--font-mono`.
- Sizes: `--text-xs` .75rem, `--text-sm` .875, `--text-md` 1, `--text-lg` 1.125, `--text-xl` 1.375, `--text-2xl` 1.75, `--text-3xl` 2.25.
- Weights: `--weight-regular` 400, `--weight-semibold` 600, `--weight-bold` 700, `--weight-heavy` 800.
- Line height: `--leading-tight` 1.35, `--leading-normal` 1.6.

## Spacing (px)
`--space-1` 4, `--space-2` 8, `--space-3` 12, `--space-4` 16, `--space-5` 24, `--space-6` 32, `--space-7` 48, `--space-8` 64.

## Radius / shadow
- `--radius-sm` 6, `--radius-md` 10, `--radius-lg` 14, `--radius-pill` 999. Law pages also: `--radius-xl` 22, `--radius-2xl` 28.
- `--shadow-sm` (cards), `--shadow-md` (dropdowns), `--shadow-lg` (modals).

## Layers (z-index)
`--z-base` 0, `--z-raised` 10, `--z-sticky` 100, `--z-dropdown` 200, `--z-overlay` 300, `--z-modal` 400, `--z-toast` 500. No other z-index values.

## Controls and touch
- `--touch-min` 44px (36px in compact density). Every button, input, row action is at least this tall.
- `--control-h` = `--touch-min`. `--control-px` = `--space-4` (`--space-3` compact).

## Motion
`--duration-fast` 120ms, `--duration-base` 200ms, `--ease` cubic-bezier(0.2, 0, 0, 1). Law pages also `--duration-slow` 420ms, `--ease-spring`. Reduced-motion zeroes durations automatically.

## RTL rule
Use logical properties: `margin-inline-start`, `padding-inline-end`, `inset-inline-start`, `text-align: start`, `border-inline-start`. Never `left`/`right`.
