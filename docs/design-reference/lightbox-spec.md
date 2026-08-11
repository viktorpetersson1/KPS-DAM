# Bynder asset lightbox — target spec (from live portal, 2026-08-11)

Source: Viktor's screenshot of `DNV_Design_Presentation_A3 V2` on
brand.kpsworld.com + earlier audit passes. This is the parity target for our
lightbox; keep OUR visual language (navy #212C40, 5px radius, Albra headings,
quiet hairlines) but match the STRUCTURE and FUNCTIONALITY.

## Layout

```
┌───────────────────────────────────────────────── ⤢  ✕ ┐   ← expand + close
│  DNV_Design_Presentation_A3 V2            ┌───────────┐│   ← serif title
│  ID 520C03B1…  ● Share media  ⊞ Add to…   │ i  ✎  ⧉  ││   ← TAB BAR
│                                            │Info Edit Ver││
│   ‹        ┌──────────────────┐            ├───────────┤│
│            │                  │            │ [title  ] ││   ← editable
│            │   asset preview  │            │ [descr  ] ││   ← editable
│            │  [👁 Preview doc]│         ›  │           ││
│            │                  │            │ Date published
│            └──────────────────┘            │ Date added
│                                            │ Original filename
│                                            │ Added by
│                                            │ Resolution / Author
│                                            ├───────────┤│
│                                            │⬇ Download all files (1)
└────────────────────────────────────────────└───────────┘┘
```

## What we already have
prev/next chevrons · metadata list · Available files · download-with-reason ·
Add to collection · Share · public link + embed · (in flight) Related assets,
crop/extend.

## GAPS to build

### 1. Tabbed right pane — Info · Edit · Versions
Tab bar pinned to the top of the pane; icons + labels (i / pencil / stacked
pages). Active tab = lighter ground, inactive = transparent. Pane body
scrolls independently; the Download button is pinned at the bottom, always
visible.

### 2. Info tab — inline editable title + description
- Title renders as a filled input (not plain text). Click → edit → blur/Enter
  saves. Optimistic UI, error toast on failure.
- "Add description" textarea placeholder underneath, same behaviour.
- Then read-only metadata rows: Date published · Date added · Original
  filename · Added by · Resolution · Author · plus our taxonomy values
  (Company, Asset Type, Sub-Type, Project, Campaign, Location, Year, Terms,
  Tags).
- Permissions: contributors/admins edit; viewers see plain text.

### 3. Edit tab — full metadata editing
Every taxonomy field as a proper control: Company (select), Asset Type +
Sub-Type (cascading selects), Project / Campaign / Location (searchable
selects), Year (number), Terms of Use (select), Tags (add/remove chips),
description (textarea). Save + Cancel; server action revalidates the grid.
Admin/contributor only.

### 4. Versions tab — version history
NEEDS SCHEMA: `asset_versions` (id, asset_id → assets cascade, version_no,
original_key, bytes, mime, width, height, uploaded_by, note, created_at) and
`assets.current_version_no`.
- List versions newest-first: thumbnail, version number, date, who, size,
  "Restore" (admin) and per-version download.
- "Upload new version" control: replaces the current file, keeps the asset id
  (so every share link and embed keeps working), regenerates derivatives, and
  writes a version row.
- This is why Bynder shows "V2" in the title — versioning is a first-class
  concept in their model.

### 5. "Preview document" hover overlay
On documents (PDF/PPTX/DOCX) the preview image gets a centred dark pill on
hover: 👁 "Preview document" → opens a full document viewer (paged PDF view
using the `pdf_preview` rendition; page-through, zoom, download).

### 6. Expand / fullscreen toggle
⤢ top-right expands the media area to the full viewport (pane hides), ✕ or
Escape returns. Bynder keeps prev/next active while expanded.

## Visual notes
- Pane is a distinct rounded card floating on the dark backdrop, not flush.
- Backdrop is deep navy (#0F1B2D-ish), media centred on it.
- Metadata labels: 13px semi-bold white; values: 13px at ~70% white.
- Primary download button: full-width, navy fill, white text, 5px radius.
- Chevrons sit OUTSIDE the media, vertically centred, low-contrast until hover.

## Build order (dependencies)
1. schema: `asset_versions` + `assets.current_version_no` (one migration)
2. tabbed pane shell + Info tab inline editing
3. Edit tab (reuses the taxonomy lookups the filter bar already loads)
4. Versions tab + upload-new-version action + derivative regeneration
5. Document viewer + hover overlay
6. Expand toggle
