# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
One person: the owner, using it to learn. They follow tech/tutorial YouTube creators and playlists and want the useful content from long videos without watching all of them.

## Product Purpose
YT Digest fetches YouTube transcripts and summarizes them with a local AI model (Ollama), entirely on the user's PC, for free. Success: the user can triage new videos quickly (read a summary, decide whether to watch) and keep a tidy library of the summaries worth keeping. Both jobs matter equally.

## Positioning
Local and private: no account, no cloud AI, no cost per summary. Follows creators and YouTube playlists and asks before summarizing new uploads.

## Operating Context
- Windows desktop app (Tauri window, React UI) that also lives in the system tray; a small paste box opens from the tray icon.
- Used alongside YouTube and a notes folder: each summary is also saved as a Markdown file in a folder per playlist ("Unsorted" when in none).
- Summaries run on a small local GPU (4 GB), typically ~10 s each; fetching from YouTube is rate-limited, so work trickles in over minutes.

## Capabilities and Constraints
- Inputs: a video, a YouTube playlist (all or the last N, saved into a new or existing playlist, then watched), or a creator channel (followed from now on; new uploads are offered, not auto-summarized).
- Each summary: a short summary, key learnings, and "try this" suggestions; plus title, channel, views, upload date, duration, thumbnail.
- The user's own playlists (create, rename, delete, add/remove summaries); "Unsorted" holds summaries in no playlist.
- Settings: export folder, AI model (with a recommended pick for the GPU), Ollama on/off, models folder, check on open, start with Windows, notifications, summary length.
- Window minimum 760 x 520.

## Evidence on Hand
Real data: ~42 summaries of tech/AI tutorial videos in two playlists. No testimonials or public users; none to invent.

## Product Principles
1. Reading comes first: a summary should be skimmable without opening anything.
2. Nothing happens to new uploads without the user saying so.
3. Show what the app is doing (fetching, summarizing, waiting) and why something failed, in plain words.
4. Everything stays on the user's machine.
