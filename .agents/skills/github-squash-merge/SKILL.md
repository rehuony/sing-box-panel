---
name: github-squash-merge
description: Check whether a GitHub pull request is ready for squash merge, perform an explicitly requested squash merge, then fast-forward the default branch and clean up verified feature branches.
---

# Squash merge a pull request

Follow the repository root `AGENTS.md`. A readiness check is read-only. An explicit squash merge request includes the guarded cleanup below unless the user narrows it. Never infer merge permission from a push, PR creation or passing checks.

## Verify the proposed merge

1. Resolve one PR and its repository. Record the URL, base, head repository, head branch and full `headRefOid`. Inspect its diff, current reviews and open review threads. If it is already closed or merged, report its state. Never start a second merge.
2. Confirm the intended base, squash support, a non-draft open PR and a conflict-free merge. Check `.github/CODEOWNERS`, repository rules, required reviews and CI on this head. Inspect `gh pr checks <url>` or equivalent, including the workflows in `.github/workflows/ci-checks.yml`. Wait for pending checks within the requested scope. Stop on missing required approvals, unresolved change requests, blocking threads, failed checks or an unknown result. An empty check list alone does not prove readiness. Never bypass protections.
3. Immediately before merging, recheck the base, head and checks. If the head changed, stop and review the new commits before proceeding. Never silently substitute an unreviewed commit.

## Merge and verify

Use the GitHub integration with squash and an expected head SHA, or `gh pr merge <url> --squash --match-head-commit <head-sha> --subject <title> --body-file -`. Supply a concise English Conventional Commit title covering the PR and its number, and a literal body describing the change. Do not request branch deletion in the merge call, bypass checks, or enable auto-merge on your own.

Re-read the PR even after a timeout. Confirm `MERGED`, the recorded head, intended base and resulting squash commit ID. If a required merge queue is involved, verify its merge strategy and wait for the actual result. A queued merge is still pending. Never retry a mutation or start cleanup while the outcome is uncertain.

## Synchronize and clean up

Use the recorded PR head for branch identity. The squash commit has a different ID.

1. Verify the checkout and remote match the PR repository, the base is its default branch and the head is a same-repository feature branch. Check `git status --porcelain` and `git worktree list --porcelain`. Proceed only from the head or default branch with a clean checkout, no active Git operation and neither branch in another worktree. Otherwise preserve the checkout and branches and report why.
2. Fetch the default branch from the verified remote with `git fetch --no-tags "$remote" "refs/heads/$base"` and record `FETCH_HEAD`. Confirm the resulting squash commit is in that fetched history with `git merge-base --is-ancestor <squash-sha> <fetched-tip>`. Check the local default tip can fast-forward to that exact tip. Switch to the default branch, run `git merge --ff-only <fetched-tip>`, and verify HEAD equals the fetched tip. Never reset a diverged branch.
3. Read the local feature ref and the live remote ref again. Each existing tip must equal the recorded PR head. Treat a verified missing ref as already removed. A failed lookup is not evidence of deletion. If either tip changed, another open PR relies on the branch, or ownership is unclear, preserve both branches. Never delete the default branch.
4. If the remote feature ref exists, verify the single push destination matches the checked repository. Use the short branch name in `$branch` and the original full PR head SHA in `$head`. The exact lease protects concurrent pushes.

   ```sh
   git push --no-follow-tags --force-with-lease="refs/heads/$branch:$head" "$remote" ":refs/heads/$branch"
   ```

   Confirm remote absence before local deletion. Stop on rejection. Never retry with a new lease or unconditional force.
5. If the local branch exists, recheck its full tip and worktree usage. If it tracks the verified remote feature ref, clear that obsolete tracking pair with `git branch --unset-upstream "$branch"`. Preserve a branch tracking another destination. Use `git update-ref -d "refs/heads/$branch" "$head"` to remove only the exact reviewed local tip, even though squash produces different ancestry. Stop on a mismatch.
6. Verify both branch states, the default branch tip and worktree status. Report the PR URL, squash commit, synchronization and any cleanup skipped or blocked. A cleanup failure does not undo the merge.
