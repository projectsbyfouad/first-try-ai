# Code documentation standards

These standards apply to the entire repository, including the React app, API server, stylesheets, and database schema.

## Comments and documentation

- Document code thoroughly. Add comments throughout each module and around its main responsibilities, workflows, state transitions, and non-obvious implementation details.
- Explain all three parts when they matter: **what** the code does, **why** the behavior or constraint exists, and **how** the implementation achieves it.
- Put a short module-level comment near the top of files whose purpose or ownership is not obvious from the filename.
- Add focused comments before meaningful sections, effects, handlers, algorithms, API routes, SQL operations, and security or persistence decisions. For multi-step flows, explain the sequence and the reason for that sequence.
- For React code, describe what state represents, why effects run, how user actions move state forward, and how async work is coordinated or cleaned up.
- For server code, describe endpoint contracts, validation boundaries, provider-specific behavior, resource cleanup, transaction boundaries, and operational assumptions.
- For CSS and SQL, explain design tokens, cross-browser rules, indexes, constraints, and migrations when their intent is not self-evident.
- Keep comments accurate when changing code. Treat comments as part of the implementation and update them alongside behavior.
- Prefer durable explanations of intent, constraints, and tradeoffs over line-by-line narration of syntax. Do not add comments that merely repeat the code.
- Use concise comments for straightforward statements and fuller explanations for workflows with important sequencing or failure behavior. Use JSDoc for exported APIs when callers need to understand inputs, outputs, or side effects.
- Avoid comments that duplicate names, labels, or types; do not use comments as a substitute for clear naming or structure.

## Changes

- When adding or modifying a feature, update documentation for the affected flow and any related API, persistence, or UI contracts.
- Preserve existing behavior unless the task explicitly asks to change it, and verify comments against the actual implementation.
- Run `npm run build` after TypeScript or UI changes and `git diff --check` before finishing.

## Git instructions

- Before beginning any edits, create a new branch and place all edits on that branch.
