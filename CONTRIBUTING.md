# Contributing

Thank you for your interest in contributing!

## Before You Start

If you plan to make major changes (especially new features or design changes), please open an issue or discussion before starting work. This helps ensure your effort aligns with the project's direction.

## Submitting Code

Please keep each pull request focused on a single purpose. Avoid mixing unrelated changes in one PR, as this can make reviewing and merging code more difficult.

Please use the [Conventional Commits](https://www.conventionalcommits.org/) format for your commit messages whenever possible. This keeps our history clear and consistent.

Before submitting code, please run the appropriate checks (use `corepack pnpm` on Windows). Prefer scoped read-only checks when touching only a few files, since `pnpm format` rewrites the entire `src/` and `scripts/` trees:

```bash
corepack pnpm check
corepack pnpm type-check
corepack pnpm exec biome check <changed-files>
```