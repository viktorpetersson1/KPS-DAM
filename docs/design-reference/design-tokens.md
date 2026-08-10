# Design tokens — extracted from live brand.kpsworld.com (Bynder), 2026-08-10

Source: computed styles read from the logged-in portal. Screenshot IDs from the audit session
are referenced in the conversation log; re-capture full-page PNGs during Phase 0 (Playwright
against the live portal while access exists).

## Typography

| Role | Font | Size / weight | Notes |
|---|---|---|---|
| Display (hero, card titles) | **Albra** (fallback Helvetica, Arial) | hero 48px/400, card title 24px/400, white on imagery | Commercial typeface — confirm web license |
| UI / body | **Sofia Pro** (`SofiaPro-Regular`, `SofiaPro-Medium`) | body 14px/400, nav links 16px/400, h1 bar 20px/600 lh 50px | Commercial (Mostardesign) — confirm license |
| Arabic (Bynder built-in, unused?) | Droid Arabic Kufi 400/700 | — | For our AR/RTL phase pick per brand guidelines instead |

## Colors

| Token | Value | Usage |
|---|---|---|
| `navy` | `#212C40` (rgb 33,44,64) | body text, primary buttons ("Upload media", "Go to all assets"), header accents |
| `white` | `#FFFFFF` | page ground, card ground, text on imagery |
| `text-muted` | `rgba(0,34,51,0.8)` | secondary buttons/labels |
| hero overlay | dark navy imagery w/ white text | homepage carousel |

## Shape & layout

- Button border-radius: **5px**; pill-ish primary buttons, navy fill, white text
- Cards: white, subtle border (no shadow on hover baseline), image-top with white overlay title (Albra 24px)
- Header: white bar; logo left (KPS diamond); nav Home/Assets/Collections; search centered on subpages; Upload media button right (navy)
- Asset grid: 5 columns at ~1520px, filename captions 14px Sofia Pro, format badge (JPG) bottom-right of thumb
- Filter bar: light gray divider row under header; dropdown panels white with counts right-aligned in gray pills

## Delivery pattern observed (validates our design)

Thumbnails served as `/files/{uuid}?account_id=…&expiry=…&signature=…&version=…` —
Bynder itself uses expiring signed URLs; our CloudFront trusted-key-group signed URLs replicate 1:1.
Portal account ID: `0a9c227a-4a07-4afe-9aa4-5b5e614982fc`.
Frontend internal APIs seen: `/v7/portal/*`, `/v7/identity/users/current_user/`,
`/api/1/portal/portals/{id}/settings/*`, `/search/filters/metapropertyNamesWithOptionsInCurrentSearch/`.
