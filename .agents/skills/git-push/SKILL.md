---
name: git-push
description: Publish committed work on a feature branch to a verified Git remote. Use when the user requests a push, including the push step of a combined request.
---

# Push one feature branch

Apply the repository root `AGENTS.md`. A push publishes existing commits. Leave working-tree edits and the index untouched.

1. Inspect `git status --short --branch`, `git branch -vv` and the intended remote's push destination. Check for multiple push URLs, mismatched tracking branches and forks. Keep credentials out of output. Confirm the destination repository and its default branch. Stop on detached HEAD, an ambiguous destination or a push to the default branch.
2. Record `git rev-parse HEAD`. Read the live target with `git ls-remote --refs <remote> refs/heads/<branch>` against the verified destination. Distinguish an absent ref from a failed lookup. Inspect outgoing commits and their diff, using the intended base for a new branch. Confirm no unrelated commits or secrets will be published.
3. If the remote already points at the intended commit, report it as current. For an existing different tip, verify it is an ancestor of the local commit. Stop on divergence or unknown ancestry. Do not pull, rewrite history or force a push to repair it.
4. Push exactly one ref with `git push --no-follow-tags <remote> HEAD:refs/heads/<branch>`. Add `--set-upstream` on the first push of a branch without an upstream. Preserve an existing upstream. Do not push tags or additional branches.
5. Read the remote ref again and compare its full commit ID with the recorded one, including after an ambiguous failure. Report the destination and any local-only changes. Open a PR only if requested.
