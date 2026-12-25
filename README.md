# PR Reviewer

A VS Code extension for reviewing GitHub pull requests with native code navigation on both sides of the diff.

> Early development. It is not published yet.

A review opens in its own window, with the base and the pull request checked out side by side. The language
extensions you already have analyze both versions. Your clone, branch and uncommitted work are not touched.

## Trying it

Run `npm ci && npm run build`, press F5 in VS Code, open a clone of a GitHub repository and pick a
pull request in the **PR Reviewer** side bar, or run **PR Reviewer: Open Pull Request for Review...**.

VS Code keeps language extensions off until you trust the review window. A pull request is someone else's code, and
trusting it lets language extensions analyze it and, for some languages, run it. The extension never decides that for you.

## What the side bar shows

- **Pull Request**: state, author, branches, description and the checks of the commit under review, each linked to GitHub.
  Pending checks are refreshed every 30 seconds while the view is visible.
- **Changed Files**: added files in green, deleted in red, modified in yellow and renamed in blue. The colors can be
  changed through `workbench.colorCustomizations`, as in `prReviewer.addedForeground`.

VS Code opens files above 50 MB without sharing them with extensions, so code navigation does not work in them, and it
stops comparing after 5 seconds, when it shows a coarser difference.

## Submitting a review

**PR Reviewer: Submit Review...**, also in the status bar with the number of drafts, approves, requests changes or
comments. It includes the drafts of your pending review on GitHub, even one started on the website. The review stays
on the commit you were looking at, and you are asked first when the pull request has newer ones.

## Updating and finishing a review

A review keeps showing the version you opened. When the pull request gets new commits, a message offers to update it, and
**PR Reviewer: Update Review** does the same. Pending comments stay on GitHub, and text you have not sent moves along with
its lines. If an update fails or is cancelled, the previous version stays.

**PR Reviewer: Finish Review** closes the window and removes its files from this computer, never anything in your clone.
In your other windows, **Reviews on This Computer** lists what is still on disk and can remove the reviews of closed and
merged pull requests.

## Dependencies

For JavaScript, TypeScript and Python, each side of the review reuses the packages installed in your clone when its
lockfile is the same. Otherwise the extension offers to install them inside the review's own folder. It always asks
first and shows the exact commands, because installing third-party code can run scripts on your machine.
**PR Reviewer: Install Dependencies...** brings the question back.

- Packages of a monorepo resolve to the version of the side you are on. An installed library that itself imports one
  of them still sees the copy in your clone, and so does a Python project installed in editable mode when the review
  does not contain the module at the top level.
- Workspace packages whose types come from a build are not resolved, because the review does not run builds.
- One Python environment is used per side, the one of the topmost project.
- JavaScript projects without a lockfile are left as they are.

## Development

- `npm run lint`
- `npm test`
- `npm run test:integration` runs the extension in a real VS Code
- `npm run test:languages` checks navigation with the Go, Python and Java extensions installed on your machine (macOS only,
  not part of CI). Add `go`, `python`, `maven`, `gradle` or `restricted` after `--` to run only some of them

## License

GPL-3.0
