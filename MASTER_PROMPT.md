# Codex continuation prompt for VS Code

Open the extracted project root (the directory containing package.json, backend, frontend and AGENTS.md), then paste:

---
You are continuing the CSI Smart Tech Factory Floor Traffic & Bay Interlock assessment. Read AGENTS.md, README.md, docs/PLAN.md, backend/src/domain/engine.js, and the tests before making changes. The PDF requirements were reviewed; the README and plan distinguish required features from deferred extensions.

Use only the existing main branch. Repository: https://github.com/MirajHossain22/Factory-Floor-Traffic-Bay-Interlock-System.git . Preserve remote history and user changes; never force-push. Do not submit an assessment form or contact the hiring team without an explicit request.

1. Run git status and review the current plan. Do not repeat checked work without a new reason.
2. Install with npm run install:all (or npm --prefix frontend ci), then run npm test and npm run build.
3. Run npm run test:e2e using installed Chrome; the browser tests use isolated servers and an in-memory database. Document actual failures, not assumed successes.
4. Address any remaining required item or concrete defect, one at a time, with the smallest complete fix. Add a meaningful regression test for safety, concurrency, persistence, or validation changes.
5. Update README and PLAN with evidence and remaining limits. Keep all six mandatory README sections and honest AI attribution.
6. Only implement optional features when requested or when required to fix a confirmed defect. Prioritize safety and consistency.
7. When asked to publish, commit and push directly to main. Verify the remote commit. When asked for a ZIP, include tracked source/docs/lockfile/screenshots, exclude node_modules, dist, databases, .git, and secrets. Near a context/budget limit, package the current work and clearly state completed and remaining plan items.

Hard rules:
- No conflicting greens; never skip GREEN -> YELLOW >=5s -> ALL_RED >=2s -> GREEN.
- Count confirmed clearance from ACK. Sending is not execution. Unknown physical state must not be presented as confirmed safety.
- Clients submit intents, never signal-state writes.
- Keep desired/actual distinct; timeout/NACK/OFFLINE must halt green grants and degrade/fail-safe.
- Persist snapshot + audit + dedupe atomically before dispatch. Failed persistence must not leave accepted-only-in-memory events.
- Keep per-junction actor serialization and persistent sequence tombstones.
- No blocking sleeps in HTTP handlers. Domain time is injected.
- Do not weaken tests or claim hardware safety from a simulator.

Report what changed, why, what passed, and the exact remaining steps. The candidate must review and submit the assessment form personally; no form URL is present.
---
