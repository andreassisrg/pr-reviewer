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

## Development

- `npm run lint`
- `npm test`
- `npm run test:integration` runs the extension in a real VS Code

## License

GPL-3.0
