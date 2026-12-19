# Spec: Scalp Terminal v1.0

The spec is the PRD at `docs/prd.md` (Russian). Domain vocabulary: `GLOSSARY.md`. Decisions: `docs/adr/`.

Tickets in `issues/` are vertical slices re-cut from PRD §16 (M1–M3). Each ticket names the PRD sections it implements and the original T-ID, used as the commit prefix (`T05: …`). Milestone gates from ADR-0003 are not encoded as blockers: only real dependencies are.

Every ticket is done only when `bun run typecheck && bun run lint && bun run test` are green, thresholds come from the defaults config (PRD App. B), and types from PRD App. A are used as-is.
