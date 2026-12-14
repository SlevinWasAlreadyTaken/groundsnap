# 0001 — Proton read-only for the MVP

Status: accepted

## Context

Proton has no public calendar API. Reading works through the calendar's iCal share link (which embeds a key, so it must stay server-side) or Proton Bridge. Writing would need Bridge or an unofficial path.

## Decision

The MVP reads Proton only. Writes (to any source) move to roadmap phase 3, "Write and sync back".

## Consequences

- MVP ships without depending on an unofficial or unstable write path.
- Proton cannot yet be the *master* calendar; events created elsewhere stay where they were created.
- iCal share links refresh slowly, so Proton events may lag; acceptable for a 15-minute widget.
