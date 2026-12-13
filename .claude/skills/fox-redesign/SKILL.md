---
name: fox-redesign
description: Audit a Fox POS/ERP page (JSX + CSS, or a screenshot) and decide if it needs a rebuild; if yes, restyle it on the existing structure using the Fox tokens. Use when the user sends a page and asks to check, fix or redesign it, or says "راجع الصفحة" / "أعد تصميم".
---

# Fox page redesign

Self-contained: everything you need is in this file and `tokens.md`. Do not assume access to the repo.
App: Electron + React, Arabic, RTL, touch POS. Reply to the user in Egyptian Arabic.

## Input you need
Page JSX **and** its CSS (or a screenshot + both files). If the CSS is missing, ask for it. Never guess styles.

## Step 1: Audit (output a table: issue / where / severity)
Check each item against `tokens.md`:
1. Hardcoded colors (`#hex`, `rgb()`) instead of `var(--color-*)`.
2. Spacing not on the scale (`--space-1..8`), or magic px values.
3. Radius / shadow / font-size / z-index outside the tokens.
4. Touch targets under `--touch-min` (44px; 36px in compact density).
5. RTL breaks: `left/right`, `margin-left`, `padding-right`, `text-align:left` instead of logical props (`inline-start/end`).
6. Missing states: hover, active, focus ring (`--color-focus-ring`), disabled, empty, loading, error.
7. Dark theme: any color that does not come from a token (so it breaks in `[data-theme="dark"]`).
8. Numbers (prices, totals) not in `--font-numeric`, or not aligned.
9. Weak hierarchy: more than one primary button, or no clear primary action.
10. Reduced motion: animations not using `--duration-*`.

## Step 2: Decide
- **0–2 issues, all minor:** patch in place. Show only the changed CSS lines.
- **3+ issues, or the hierarchy/layout is the problem:** restyle the whole page (still Step 3 rules).
Say which one you chose and why, in one line.

## Step 3: Restyle rules (non-negotiable)
- **Keep the structure.** Do not change the DOM tree, element order, class names, ids, props, handlers, text content or i18n keys. Only CSS changes. If a new wrapper is truly needed, list it separately under "structure changes (optional)" and do not apply it silently.
- Use only tokens from `tokens.md`. No new colors, fonts or sizes. If a needed token is missing, say so instead of inventing one.
- Logical CSS properties only (RTL).
- Page-level palette (warm paper / peach / slate) is inherited from the page's scope class. Do not override `--color-bg`, `--color-surface`, `--color-text`, `--color-border` inside the page.
- `--color-primary` is the store brand color (changes per store). Use it for the one primary action. Sector identity uses `--pos-sector-accent` (header strip, icon, active chip), never for the primary button.
- Every interactive element gets hover, active, `:focus-visible` and disabled styles.

## Step 4: Output
1. Audit table.
2. Decision line.
3. The updated CSS in one code block (and JSX only if the user allowed structure changes).
4. A short before/after list of what changed and why.
5. One line: what you did not check (e.g. dark theme not visually verified).
