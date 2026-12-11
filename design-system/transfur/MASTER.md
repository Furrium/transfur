# TRANSFUR — interface direction

The product is a wallet and an auction desk for Handshake. It is a tool someone keeps open
while doing something that costs money. The interface should read as an instrument: quiet,
precise, dense, and impossible to mistake for a template.

## What was wrong

The palette had been changed to brand mint on near-black, and it still felt like the upstream
product. Colour was never the problem. Four structural things were:

1. **Elevation was coloured light.** Every raised surface carried a mint glow
   (`0 0 42px rgb(brand / 0.14)`). Coloured halos are a gaming-hardware cue, not depth. Depth
   on a near-black canvas comes from a black shadow plus one lit pixel along the top edge.
2. **The real appearance system was still the upstream one.** `%btn-primary`, `%panel`,
   `%box-input` and `%h1–%h7` in `variables.scss` style most of the app, and they still carry
   the original's radii, padding and shadows. The `--fns-*` tokens were used by the few
   components written since.
3. **48 of 110 stylesheets still hard-code light-theme colours** (`$athens-gray`,
   `$azure-blue`, `$white`, `$black`) and are forced into dark by overrides in `global.scss`.
   A patched dark theme reads as patched.
4. **The shell was drawn as panels.** Sidebar lighter than the content, top bar a surface of
   its own, active nav item signalled three times over (fill + tint + underline).

## Decisions

**Value before shadow.** Surfaces are separated by one step of luminance and a single hairline.
`--fns-hairline` is its own token, because a divider is not a border and neither is a shadow.

**Radius: 4 / 6 / 10.** Down from 4 / 8 / 12. Tighter corners read as machined rather than
web-template.

**Type.** UI stays a neutral grotesk; every number that can be compared uses the mono face with
tabular figures. No display face: a wallet is not a poster.

**Accent discipline.** Brand mint appears on: the primary action, the current location, a live
state, and focus. Nowhere else. If everything glows, nothing is emphasised.

**Density 8/10.** 4px grid, 36px table rows, 32px controls. This is a desk, not a landing page.

**Motion.** 140ms for state, 220ms for surfaces, one easing pair. Movement must mean something
happened; nothing moves to decorate.

## Tokens

Layer order: primitive → semantic → component. Components read semantic tokens only.

| Token | Light | Dark |
|---|---|---|
| `--fns-canvas` | `#f1f1f3` | `#131313` |
| `--fns-surface` | `#ffffff` | `#1f1f1f` |
| `--fns-surface-sunken` | `#eaeaee` | `#0d0d0d` |
| `--fns-surface-raised` | `#ffffff` | `#242424` |
| `--fns-hairline` | `rgb(22 22 26 / .08)` | `rgb(255 255 255 / .08)` |
| `--fns-border` | `#e2e2e2` | `rgb(255 255 255 / .12)` |
| `--fns-text` | `#16161a` | `#ffffff` |
| `--fns-text-secondary` | `#4a4a52` | `rgb(255 255 255 / .65)` |
| `--fns-text-muted` | `#909095` | `rgb(255 255 255 / .38)` |
| `--fns-brand` | `#00a97e` | `#5cffd0` |
| `--fns-accent-contrast` | `#ffffff` | `#04121f` |
| `--fns-shadow-sm/md/lg` | black, low alpha | black, deeper + top inset highlight |

The dark ramp is taken from Uniswap's design system (`packages/mycelium`,
`semantic-colors.generated.ts`): surfaces are a numbered ladder — `#131313`, `#1f1f1f`,
`#242424` — and text is white at three alphas rather than three greys, so text and borders stay
in step with whichever surface they land on. Borders are `rgb(255 255 255 / .12)`, their
`surface3`. Values read from the source, not chosen by eye.

Radius `2/4/6/pill`; text `11/13/14/16/20/26/32`; space `0/4/8/12/16/24/32/48`.

## Primitives

**Button.** Three levels only. Primary: solid brand, `--fns-accent-contrast` ink, 32px, radius 6.
Secondary: transparent, hairline border, text ink. Quiet: no border, text-secondary, underline on
hover. One primary per screen. Destructive is a colour on secondary, never a fourth level.

**Input.** Sunken ground, hairline border, 32px, radius 6, focus = ring only (no colour change).

**Table.** Header: 11px caps, `--fns-tracking-label`, muted, on `--fns-surface-sunken`, one
hairline. Rows 36px, hairline separators, no zebra. Numeric cells mono, right-aligned where the
column is a quantity. Row hover is a 4% ink wash; the whole row is the target when it opens.

**Tabs.** Text with a 2px rule under the active one. No pills, no fills.

**Modal.** Surface on a scrim, radius 10, `--fns-shadow-lg`. Results float bottom-right with no
scrim (see `Modal` `placement="corner"`).

**Nav.** Rail on `--fns-surface-sunken`. Active item: 8% brand tint and a 2px inset brand rule.
No underline, no fill, no shift on hover.

## Migration order

1. Tokens and the shell — done.
2. `variables.scss` placeholders (`%btn-*`, `%box-input*`, `%panel`, `%h*`) onto tokens. This is
   the single biggest visible step: it changes every page at once.
3. Sweep the 48 stylesheets still holding light-theme literals, and delete the dark overrides in
   `global.scss` that they made necessary.
4. Page-level passes (Portfolio, Exchange, Domain manager, Settings) against the primitives.

Each step ships and is looked at before the next. Nothing is restyled blind: the shell and the
primitives are visible on every screen, so a mistake there is a mistake everywhere.
