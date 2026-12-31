---
name: git-branch
description: Choose or create the task branch before editing tracked files, or switch branches when explicitly requested. Use for branch setup and selection.
---

# Choose the working branch

Read the repository root `AGENTS.md` for authorization. A request for a branch name or status is read-only.

1. Check `git status --short --branch`, `git branch --show-current` and `git worktree list`. Identify the default branch from the intended repository's remote HEAD or hosting metadata. Resolve uncertainty with `git ls-remote --symref <remote> HEAD`.
2. Reuse the current non-default branch for ordinary edits. For an explicitly requested switch, verify the branch and intended starting point. On detached HEAD, establish which commit to keep and which branch to use before editing.
3. From the default branch, derive a short lowercase name such as `feature/rule-list-refresh`. Check it with `git check-ref-format --branch <name>` and check for collisions in local and known remote branches. Create it at the current commit with `git switch -c <name>` unless another base was requested. Do not reset an existing branch to reuse its name.
4. Keep staged and unstaged edits intact. If switching would overwrite work, stop and identify the conflicting paths. Do not stash, discard or pull automatically.
5. Confirm the branch, starting commit and preserved edits with `git status --short --branch` and `git rev-parse HEAD`. Continue with the requested work.
