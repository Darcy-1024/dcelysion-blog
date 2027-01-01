# Contributing

Start with the [documentation index](docs/README.md) and the setup instructions in the [Chinese README](README.md) or [English README](README.en.md). For a major feature or design change, open an issue or discussion to agree on the scope before implementation.

## Prepare a pull request

- Keep each pull request focused. Use [Conventional Commits](https://www.conventionalcommits.org/) for commit messages.
- Describe the affected pages or workflows, the expected behavior, and what you verified. For a visual change, include screenshots from the updated page and identify the relevant viewport or theme. Update the README description and screenshots when an illustrated feature changes.
- Update the documentation for any changed setup, configuration, behavior, or operational procedure. For changes to the admin dashboard, check the [admin guide](admin/README.md) and use its isolated fixtures for local validation.

## Select the checks that match your change

Use the [verification matrix](docs/agent-reference/build.md#验证要求) to choose checks for the area you changed. Use the pinned pnpm version from `package.json`. The commands below use Corepack, including on Windows.

- For documentation changes, run `corepack pnpm check:docs` and review the text, references, and diff.
- For a scoped code or configuration change, run the relevant type or behavior checks and `corepack pnpm exec biome check <changed-files>` where applicable. `pnpm lint` and `pnpm format` rewrite the configured source trees.
- For changes to generated assets or build behavior, check the relevant output from a full build. Use the [deployment guide](docs/agent-reference/deploy.md) for release verification when the change is deployed.

In the pull request, list the checks you ran and their results. Label relevant checks you could not run and explain the gap. Local fixture results, deployment status, and production checks each have their own evidence.
