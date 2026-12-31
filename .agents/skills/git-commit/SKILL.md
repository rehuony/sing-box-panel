---
name: git-commit
description: Stage the requested changes and create a local Git commit. Also use to draft or check a commit message without writing to Git.
---

# Commit a scoped change

Read the repository root `AGENTS.md`. For a message-only request, inspect the requested changes and return the message without staging or committing.

1. Confirm a non-default task branch. Inspect `git status --short --branch --untracked-files=all`, `git diff` and `git diff --cached`. Review new files and symlink targets. Distinguish existing staged work from unstaged edits, including changes within the same file.
2. Match the scope to the request. For staged-only commits leave the index untouched. Otherwise stage reviewed paths with `git add -- <paths>` or select individual hunks. Preserve other work. If unrelated staged changes cannot be isolated safely, stop and explain. Exclude private data and generated outputs listed in `.github/CONTRIBUTING.md`.
3. Inspect the exact staged patch with `git diff --cached --stat` and `git diff --cached`. Check `git diff --cached --check` and the relevant tests per `AGENTS.md`. Reuse results for unchanged inputs. Distinguish pre-existing failures and untested changes. Do not create an empty commit.
4. Write one English Conventional Commit by default. Use `type(scope): imperative summary` with an optional scope, a lowercase verb and a header of at most 72 characters. Let the primary change determine the type. Explain important secondary changes or migration impact in the body. Use `!` only for a verified breaking contract. Include only supported issue references or requested trailers.
5. Commit the reviewed index with `git commit`. Honor hooks and signing settings. A failed hook calls for inspecting the resulting diff before retrying. Never amend or bypass hooks automatically.
6. Verify `git show --stat --oneline HEAD` and `git status --short --branch`. Report the branch, short commit ID, checks and remaining work. Stop before pushing unless separately requested.
