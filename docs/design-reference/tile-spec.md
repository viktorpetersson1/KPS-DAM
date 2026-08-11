# Bynder tile spec — measured from live brand.kpsworld.com, 2026-08-11

Computed styles read from the running Bynder grid at a 1536px viewport
(5 cards per row). Apply to BOTH the asset grid and the collections grid so
the two surfaces match, exactly as they do on Bynder.

## Card

| Property | Value |
|---|---|
| Width | **224px** (5 per row at 1536 viewport) |
| Height | **184px** total (140 image + 44 caption band) |
| Background | `#FFFFFF` |
| Border | **none** |
| Radius | **5px** (image corners `5px 5px 0 0`) |
| Shadow | `rgba(3,16,38,.1) 0 1px 4px -1px` (+ a second faint layer) |
| Padding | 0 |
| Horizontal gap | **32px** between cards |
| Vertical pitch | **216px** row-to-row (= 184 card + 32 gap) |

Key finding: the card is **shadow-defined, not border-defined**. Our current
tiles use a hairline border and no shadow — that is the main visual mismatch.

## Image area

| Property | Value |
|---|---|
| Size | 224 × 140 → aspect **1.6 (8:5)** |
| object-fit | **`scale-down`** — NOT `cover` |
| Corners | top 5px, bottom square |

Second key finding: Bynder **never crops**. Logos, PDFs and portrait shots are
shown whole, letterboxed against the card. Our tiles use `background-size:
cover`, which crops — the reason our logo tiles look tighter than theirs. Use
an `<img>` with `object-fit: scale-down` (or `background-size: contain`).

## Format badge

Bottom-right of the image area (offset ≈ x 177, y 104 within the card).

| Property | Value |
|---|---|
| Font | Sofia Pro 12px / weight 400 |
| Colour | `#FFFFFF` on `rgba(3,16,38,.7)` |
| Radius | 5px · Padding `0 6px` |

## Caption

| Property | Value |
|---|---|
| Font | Sofia Pro **16px** / weight 400 |
| Colour | `#212C40` |
| Position | left inset **16px**, top ≈ 152px (i.e. 12px under the image) |
| Truncation | single line, ellipsis |

Ours currently uses 13px semibold — Bynder is noticeably larger and lighter.

## Deltas to fix in our build

1. Border → drop it; add the two-layer soft shadow.
2. `cover` → `scale-down` (stop cropping).
3. Caption 13px/600 → 16px/400, 16px left inset.
4. Tile width 218 → 224; gap 20 → 32.
5. Image ratio 3:2 → 8:5 (1.6).
6. Badge: match the translucent navy pill, 12px, bottom-right.
