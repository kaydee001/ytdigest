---
version: 1
slug: "src-app-tsx"
primary_target: "src/App.tsx"
related_targets: ["src/Sections.tsx","src/Library.tsx","src/Detail.tsx"]
---

# App shell (Home, playlist, creator pages, detail drawer, settings, tray paste box)

Mode: Operate. One learner at a Windows desktop, mostly evenings, YouTube open in the next window. Job: triage new summaries fast and keep a tidy library in playlists.

## Direction contract

THESIS: Playlists are transit lines and every summary is a stop you can read at a glance: a coloured line bullet, a title, the summary's first lines, and how long the video runs. Refuses the category default of a thumbnail grid with grey cards.

OWN-WORLD: Near-black signage ground (#0e0f11) with a cooler rail (#15171a); one workhorse sans (Segoe UI Variable) at a tight 1.125 scale, tabular numerals for every figure. Amber #ffb000 is the signal colour (primary action, live work). Each playlist owns a line colour shown as a round bullet with initials; Unsorted is grey. No serif, no cards-in-cards, hairline row dividers.

STORY: The user opens the app, reads the board (summaries, video time skipped, this week, what is running), answers new uploads, skims rows by their previews, opens one in the drawer, files it into a line.

FIRST VIEWPORT: Left rail 264px: name, Check for updates, Home, Playlists as line bullets with counts, Unsorted, Creators, Ollama status and Settings at the bottom. Main column max 960px: paste bar with amber Add, then the four-cell board, then New videos (if any), In progress, Summaries as rows: bullets column, title + channel/age + two-line preview, duration figure over a duration bar.

FORM: Transit Board, IMPECCABLE'S PICK (position 1 of my list); seed:62f1e23c99863e41. Kept from declined: queued vs summarizing drawn as dashed vs solid duration bar (Emission Rail); J/K moves between summaries (Vertical Feed).

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
