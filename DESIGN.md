---
name: Perks & Pawns
description: Warm, dark interface for a retro pixel-art chess variant.
colors:
  canvas: "#211d25"
  surface: "#302830"
  surface-raised: "#493640"
  ink: "#f5eadc"
  muted: "#d3c0b9"
  accent: "#eab48e"
  focus-ring: "#f1bd8f"
typography:
  interface:
    fontFamily: '"Oxanium Variable", sans-serif'
  notation:
    fontFamily: '"DM Mono", monospace'
spacing:
  hit-size: "44px"
  action-gap: "8px"
components:
  power-confirm:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.surface}"
    height: "{spacing.hit-size}"
    padding: "0 18px"
  power-card:
    backgroundColor: "{colors.surface-raised}"
    padding: "12px"
---

# Perks & Pawns interface

<!-- impeccable:design-map -->
Name: Perks & Pawns
Colors: canvas #211d25, surface #302830, surface-raised #493640, ink #f5eadc, muted #d3c0b9, accent #eab48e, focus-ring #f1bd8f
Fonts: Oxanium Variable (interface); DM Mono (notation)
Spacing: hit-size 44px, action-gap 8px
Map: styles.css
Map: src/showcase.ts
Map: src/piece-art.ts
Map: src/power-card.ts
Map: server/statistics-page.ts
Full: .impeccable/design-full.md (read a section when you need its detail)
