---
name: github-pr
description: Prepare or open a GitHub pull request for a published feature branch. Use for PR creation, draft PRs or writing a title and description.
---

# Prepare a pull request

Read the repository root `AGENTS.md`, `.github/CONTRIBUTING.md` and `.github/PULL_REQUEST_TEMPLATE.md`. For a title or description only, use the requested diff and the template, then return the draft in chat. Skip publication, duplicate lookup and PR creation. Opening a draft PR on GitHub is a remote write.

1. Resolve the repository, base and head, including their owners. Default to the destination's default branch unless another base was requested. For creation, verify the live head matches the intended commit. If publication is missing, use the push skill only when authorized. Never let a PR tool implicitly push or create a fork.
2. Before creation, look up open PRs with the same base and head, checking the head repository as well as the branch name. Return the existing PR if it matches. Editing one needs its own authorization.
3. Review the entire proposed change using the live comparison or verified local refs with `git log --oneline <base>..<head>` and `git diff <base>...<head>`. Separate local-only edits. Check for secrets and unrelated commits. Resolve an empty or unexpected comparison before publishing.
4. Follow the contribution guide's issue and validation requirements. Run `make check` before opening. Reuse matching results and add the applicable race, fuzz, platform or release checks. Record which revision was tested, exact commands, results and any omissions. If the checkout differs from the PR, do not attribute its results to the PR.
5. Write an English title suitable for the squash commit and fill in the repository template. Explain the problem, behavior, compatibility, security and validation. Check only verified boxes. Use real issue links, and reserve closing keywords for issues the PR resolves.
6. Create the PR with the host integration or `gh pr create --repo <owner/repo> --base <base> --head <head> --title <title> --body-file -`. Supply the body as literal text. Use an owner-qualified head for a fork and `--draft` when requested. Verify the returned URL, base, head commit and draft status. After an uncertain response, check for an existing PR before retrying.
7. Report the URL and outstanding checks. Stop before merging unless explicitly requested.
