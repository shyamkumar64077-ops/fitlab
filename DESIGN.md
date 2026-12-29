# FITLAB — Design Direction & Architecture (`DESIGN.md`)

## Concept Card

```
Name:        FITLAB
Idea:        Your wardrobe viewed through optical liquid glass — instant, private, free outfit curation built only from clothes you actually own.
Metaphor:    An Apple-caliber optical atelier desk: curved crystal lenses gliding over tactile linen swatches and luminous caustics.
Signature:   Refractive Liquid Glass segmented dock + live Harmony Score Lens gauge driven by Sanzo Wada's real 1933 colour dictionary (159 colours, 348 palettes).
Emotion:     Calm, weightless, luminous, effortlessly capable — zero paywalls, zero clutter.
Motion verb: Settle like refractive glass (smooth spring easing, gentle specular sheen drift, zero jarring cuts).
Screenshot:  The floating Liquid Glass Lab over soft pastel Sanzo Wada caustics with a composed outfit, 9.2 Harmony Score lens, and matched 3-swatch Wada palette ribbon.
```

## Palette Roles (Dual Adaptive Glass)

### Light Pearl Glass (default)
- `ground`: `#F4F4F9` (soft cool porcelain backdrop behind refractive caustics)
- `ink`: `#181629` (primary text, >14:1 contrast on light glass)
- `muted`: `#524E66` (secondary text, >6.5:1 contrast on light glass)
- `line`: `rgba(255, 255, 255, 0.72)` outer specular rim + `rgba(24, 22, 41, 0.08)` subtle structural hairline
- `accent`: `#5E5CE6` (refined Apple indigo/lavender crystal accent)
- `curtain`: `#1C1B28` (bottom obsidian glass CTA band)

### Obsidian Dark Glass (adaptive toggle)
- `ground`: `#0B0C14`
- `ink`: `#F5F6FA`
- `muted`: `#B4B3CA`
- `line`: `rgba(255, 255, 255, 0.16)` rim + `rgba(255, 255, 255, 0.34)` top specular edge
- `accent`: `#7D7AFF`

### Semantic Tile / Accent Dots (honoring Awtfit's 2x2 mark + Sanzo Wada prism)
- Violet `#9D84FF`, Aqua `#22C7E5`, Marigold `#F4B400`, Rose `#EC4899`, Sage `#12B76A`

## Typography
- Display & UI: `-apple-system, BlinkMacSystemFont, "SF Pro Display", "Plus Jakarta Sans", "Segoe UI", system-ui, sans-serif` (fluid `clamp()`, tight `-0.03em` display tracking, `leading: 1.06`)
- Data / Hex / Score Readouts: `"SF Mono", "JetBrains Mono", ui-monospace, monospace` with `font-variant-numeric: tabular-nums`

## Liquid Glass Optical Stack
1. **Dynamic caustic + mosaic canvas** underneath (`pointer-events: none`) so `backdrop-filter` genuinely bends shifting colour fields.
2. **SVG `<feDisplacementMap>` lens filter** applied sparingly to the primary floating navigation bar and hero dock pill for true curved-edge refraction (graceful CSS `backdrop-filter` fallback outside Chromium).
3. **Specular Rim Lighting**: multi-layered `inset` box-shadows mimicking overhead curved glass rim illumination.
4. **Pointer-Tracking Sheen**: CSS custom properties `--gx`, `--gy` drive a soft radial specular glint across interactive glass cards.
5. **Contrast First**: every text label sits over a sufficiently frosted surface (`0.58–0.78` alpha) guaranteeing WCAG AA (4.5:1+) legibility.

## Formal Invariants (Rattle-Inspired Engine Contracts)
- Inspired by `anthropics/rattle`'s `requires`/`ensures` philosophy, every call into FITLAB's outfit generator and scorer validates preconditions and postconditions in `src/engine/contracts.js` and is verified via `node --test tests/stylist.test.mjs`:
  - Outfit contains no duplicate garment IDs.
  - Every generated outfit satisfies coverage (top + bottom, or dress).
  - Outer layer is attached only when temperature threshold or manual pin warrants it.
  - Harmony score and every sub-score lie strictly in `[0, 10]` and are finite numbers.
  - Palette mode strictly scores garment colours against real Sanzo Wada CIELAB ΔE distances.

## Reference Influences
- Clean-room layout parity: `outfit-ai.com/ai-stylist/` (sticky header, pastel mosaic hero, 2-column editorial + sticky app preview rail, Related 3-up cards, FAQ accordions, dark bottom CTA band, 4-column footer).
- Awwwards Liquid Glass craft: `INSANE0777/Awwwards-mcp`, `juliobsz/skills` (`/awwwards`), and optical SVG refraction techniques.
- Colour data: Sanzo Wada (1933) *A Dictionary of Colour Combinations* digitized under MIT license (`mattdesl/dictionary-of-colour-combinations`).
