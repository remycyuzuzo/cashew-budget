# BudgettingApp · Cashew

For hosted budgets and SMS automation, read [the project diary](docs/project-diary.md) before editing. Run `git status --short --branch --untracked-files=all` and `node scripts/progress.mjs` from the repository root. Compare the last checkpoint with the actual files, including untracked work.

- [Development plan](docs/development-plan.md) defines task IDs, ownership, dependencies and tests. [Product design](docs/web-automation-plan.md) and [hosting](docs/free-deployment-plan.md) explain the decisions.
- Continue assigned or interrupted work first. For a new task, record the ID and owner before editing. Use the task's own file in `docs/checkpoints/` for checkpoints, including partial work. Record the next concrete action when it becomes clear, while the session still has credit.
- Respect other people's edits. Never put real SMS, credentials, database exports or personal balances in the diary, fixtures, commit messages or logs. Use synthetic examples.
- Planning, implementation, verification and live deployment are separate states. Never assume a service is deployed or a check passed based on a plan.
