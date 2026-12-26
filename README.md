# PR Reviewer

A VS Code extension for reviewing GitHub pull requests with native code navigation on both sides of the diff.

A review opens in its own window, with the base and the pull request side by side as real files. The language extensions
you already have analyze both versions. Going to a definition, implementation or type from either side opens the
destination as a comparison too, with the cursor on the side you came from. Your clone, branch and uncommitted work are not
touched.

You can also read and write review comments, see the description and the checks, and approve, request changes or comment.

> Early development. It is not on the Marketplace.

Guia em português, com instalação, uso e publicação: [docs/GUIA.md](docs/GUIA.md).

## Requirements

- VS Code 1.148 or later, on the desktop. VS Code for the Web does not work. Remote windows may work, but are not tested.
- Git, and a local clone of the repository.
- A GitHub account on github.com. GitHub Enterprise Server is not supported.
- The language extension of the code you review. See [Languages](#languages).
- Memory for two copies of the project. See [Performance](#performance).

It is tested by hand on macOS. On Linux the automated tests also cover the extensions of all [languages](#languages) below,
and on Windows they run without them.

## Installing

There is no published version, so build the package:

```sh
npm ci
npm run package
```

Then run **Extensions: Install from VSIX...** in VS Code and choose the `.vsix` file, or run
`code --install-extension pr-reviewer-0.1.0.vsix`.

## First use

1. Open the folder of your clone in VS Code.
2. Open **PR Reviewer** in the activity bar and choose **Sign In**. VS Code handles the GitHub sign-in.
3. Pick a pull request. They are grouped into the ones waiting for your review, the ones you created and all that are open.
   **PR Reviewer: Open Pull Request for Review...** opens one by its number, also when it is closed.
4. The review opens in a new window, in Restricted Mode. You can read and comment right away.
5. To navigate the code, trust the window with **Manage Workspace Trust**, if you trust the pull request. See
   [Security](#security).

## Reviewing

- **Pull Request** shows the state, author, branches, description and checks of the commit under review.
  Pending checks are refreshed every 30 seconds while the view is visible.
- **Changed Files** shows added files in green, deleted in red, modified in yellow and renamed in blue. The colors can be
  changed through `workbench.colorCustomizations`, as in `prReviewer.addedForeground`.
- The usual shortcuts and menus for definitions, declarations, type definitions, implementations and references work on
  both sides. Results come only from the side you started on. A file that exists on one side only is shown next to an
  empty one, and library code opens as a regular file.
- Files opened with Ctrl/Cmd+click, search or the explorer turn into comparisons.
- All files are read-only.

The left side is the point where the pull request left its base branch, as in the "Files changed" tab on GitHub.

## Commenting

Comment on a line, a range of lines or a whole file, on the lines where GitHub accepts comments. **Start Review** keeps the
comment as a draft in your pending review on GitHub, and **Add Comment** publishes it at once. While you have a pending
review, GitHub only accepts drafts, so only **Add to Review** is offered. You can reply to conversations and resolve or
reopen them. Outdated ones stay available in the Comments panel.

If sending fails, the text stays in the editor so that you can try again.

## Submitting a review

**PR Reviewer: Submit Review...**, also in the status bar with the number of drafts, approves, requests changes or
comments. It includes the drafts of your pending review on GitHub, even one started on the website. The review stays
on the commit you were looking at, and you are asked first when the pull request has newer ones. On your own pull request
GitHub only lets you comment.

## Updating a review

A review keeps showing the version you opened. When the pull request gets new commits, a message offers to update it, and
**PR Reviewer: Update Review** does the same. Pending comments stay on GitHub, and text you have not sent moves along with
its lines. If an update fails or is cancelled, the previous version stays.

## Finishing a review

**PR Reviewer: Finish Review** closes the window and removes its files from this computer, never anything in your clone.
What a language server writes after that is removed the next time you open VS Code.
In your other windows, **Reviews on This Computer** lists what is still on disk and can remove the reviews of closed and
merged pull requests. On Windows, the files may stay until another VS Code window opens.

## Languages

| Language | Extension | Also needs | Definition | References | Implementation |
|---|---|---|---|---|---|
| TypeScript | included in VS Code | - | yes | yes | yes |
| JavaScript | included in VS Code | - | yes | yes | - |
| Python | [`ms-python.python`](https://marketplace.visualstudio.com/items?itemName=ms-python.python) + [`ms-python.vscode-pylance`](https://marketplace.visualstudio.com/items?itemName=ms-python.vscode-pylance) | - | yes | yes | yes |
| Java | [`redhat.java`](https://marketplace.visualstudio.com/items?itemName=redhat.java) | - | yes | yes | yes |
| Go | [`golang.go`](https://marketplace.visualstudio.com/items?itemName=golang.go) | `gopls` | yes | yes | yes |
| C, C++ | [`ms-vscode.cpptools`](https://marketplace.visualstudio.com/items?itemName=ms-vscode.cpptools) | - | yes | yes | - |
| C# | [`ms-dotnettools.csharp`](https://marketplace.visualstudio.com/items?itemName=ms-dotnettools.csharp) | .NET SDK | yes | yes | yes |
| PHP | [`bmewburn.vscode-intelephense-client`](https://marketplace.visualstudio.com/items?itemName=bmewburn.vscode-intelephense-client) | - | yes | yes | ¹ |
| Ruby | [`Shopify.ruby-lsp`](https://marketplace.visualstudio.com/items?itemName=Shopify.ruby-lsp) | Ruby 3 ² | yes | yes | - |
| Rust | [`rust-lang.rust-analyzer`](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer) | Rust | yes | yes | yes |
| Kotlin | [`JetBrains.kotlin-server`](https://marketplace.visualstudio.com/items?itemName=JetBrains.kotlin-server) | Java | yes | yes | yes |
| Swift | [`swiftlang.swift-vscode`](https://marketplace.visualstudio.com/items?itemName=swiftlang.swift-vscode) | Swift | yes | yes | yes |
| Dart | [`Dart-Code.dart-code`](https://marketplace.visualstudio.com/items?itemName=Dart-Code.dart-code) | Dart SDK | yes | yes | yes |
| Scala | [`scalameta.metals`](https://marketplace.visualstudio.com/items?itemName=scalameta.metals) | Java | yes | yes | yes |
| Lua | [`sumneko.lua`](https://marketplace.visualstudio.com/items?itemName=sumneko.lua) | - | yes | yes | - |
| Elixir | [`JakeBecker.elixir-ls`](https://marketplace.visualstudio.com/items?itemName=JakeBecker.elixir-ls) | Elixir | yes | yes | - |
| Haskell | [`haskell.haskell`](https://marketplace.visualstudio.com/items?itemName=haskell.haskell) | GHCup ² | yes | yes | - |
| R | [`REditorSupport.r`](https://marketplace.visualstudio.com/items?itemName=REditorSupport.r) | R, `languageserver` | yes | yes | - |
| Julia | [`julialang.language-julia`](https://marketplace.visualstudio.com/items?itemName=julialang.language-julia) | Julia | yes | yes | - |
| Perl | [`bscan.perlnavigator`](https://marketplace.visualstudio.com/items?itemName=bscan.perlnavigator) | Perl | yes | - | - |
| Vue | [`Vue.volar`](https://marketplace.visualstudio.com/items?itemName=Vue.volar) | - | yes | yes | - |
| Svelte | [`svelte.svelte-vscode`](https://marketplace.visualstudio.com/items?itemName=svelte.svelte-vscode) | - | yes | yes ³ | - |
| Terraform | [`hashicorp.terraform`](https://marketplace.visualstudio.com/items?itemName=hashicorp.terraform) | - | yes | yes | - |
| Shell script (Bash) | [`mads-hartmann.bash-ide-vscode`](https://marketplace.visualstudio.com/items?itemName=mads-hartmann.bash-ide-vscode) | - | yes | yes | - |
| Zig | [`ziglang.vscode-zig`](https://marketplace.visualstudio.com/items?itemName=ziglang.vscode-zig) | - | yes | yes | - |
| PowerShell | [`ms-vscode.PowerShell`](https://marketplace.visualstudio.com/items?itemName=ms-vscode.PowerShell) | PowerShell | yes | yes | - |

"Yes" was checked on Linux with VS Code and the real extension, on both sides of a review of a small project. A dash under
Implementation means that it does not apply or was not checked. Perl Navigator does not find references.

1. Going to an implementation is a paid feature of Intelephense.
2. If you never used the extension on this computer, open a regular project first and wait for it to install its server.
   Otherwise it does so for both sides at the same time, and one of them fails.
3. TypeScript finds what a component uses only with `svelte.enable-ts-plugin`, which the extension offers to turn on.

- For C and C++, `llvm-vs-code-extensions.vscode-clangd` also finds definitions. Without a `compile_commands.json` in the
  repository, it finds references only in open files.
- For C#, the review hides `.sln` and `.slnx` files from the explorer and search, because the extension would ask for one of
  the two solutions and load only that side. C# Dev Kit was not tested.
- For Kotlin, `fwcd.kotlin` did not find anything in our checks.

Other languages work as far as their extensions support two copies of a project in one window.

### Dependencies

For JavaScript, TypeScript and Python, each side of the review reuses the packages installed in your clone when its
lockfile is the same. Otherwise the extension offers to install them inside the review's own folder. It always asks
first and shows the exact commands. **PR Reviewer: Install Dependencies...** brings the question back.

The other languages use the shared caches of your user, and their extensions may download what is missing.

## Security

A pull request is someone else's code. This is what the extension does about it:

- **Restricted Mode.** VS Code keeps language extensions off until you trust the review window. Trusting it lets them
  analyze the code, and some of them run it, such as the build scripts of Gradle, Cargo, sbt, Mix or Swift packages.
  Many can also download dependencies. The extension never trusts a window for you.
- **Windows that are trusted already.** When you trusted a folder above the review, such as your home folder, or
  trusted the same review before, VS Code trusts it without asking. The extension then asks before it writes any file of
  the pull request to disk.
- **Installing dependencies** can run scripts of the pull request and of its packages. It happens only in a trusted window,
  after you confirm a dialog that names the author and lists the commands (`npm`, `pnpm`, `yarn`, `pip`, `uv`, `poetry` or
  `pipenv`).
- **Git** runs to fetch, compare and check out both versions. The hooks of your clone do not run, symbolic links of the pull request
  become plain text files, and Git LFS files and submodules are not downloaded.
- **Settings.** From the `.vscode/settings.json` of the repository only these apply, because others could change what you
  see: `files.associations`, `go.buildTags`, `java.import.exclusions`, `java.import.maven.projectNameTemplate`,
  `java.project.referencedLibraries`, `java.project.sourcePaths`, and `exclude`, `extraPaths` and `include` of
  `python.analysis`. The review writes its own version of that file to disk, and shows you the committed one.
- **Descriptions and comments** cannot run commands. Images in comments become links. Descriptions show only images that
  GitHub serves.

### What is stored

- Each review is a folder in the extension's global storage, `User/globalStorage/andreassisrg.pr-reviewer/sessions` inside
  the data folder of VS Code. It holds both versions of the code, the title, author and commits of the pull request, the path
  of your clone and any dependencies installed for the review. It reads Git objects from your clone instead of copying them,
  so deleting or moving the clone breaks the review.
- Draft comments are stored on GitHub, in your pending review. Text you have not sent exists only in the window.
- The GitHub token stays in VS Code, which provides it when needed. The extension never writes it to disk or to its log.
  VS Code asks GitHub for the `repo` scope, which includes private repositories.

### Network access

The extension talks to `api.github.com` and fetches commits from `github.com`. Descriptions load images from
`githubusercontent.com`. An open review looks for new commits about every two minutes while its window is focused. There is
no telemetry. Package managers and language extensions make their own connections.

## Performance

Both versions of the project are open at once, so the language servers do about twice the work of a normal window.
Measured with changes of real pull requests on an Apple Silicon Mac with 8 cores and 16 GB, which was also doing other work:

| | TypeORM | Django | Moby | Dubbo |
|---|---|---|---|---|
| Language and size | TypeScript, 3,600 files | Python, 2,900 files | Go, 10,900 files with vendored ones | Java, 4,300 files in 121 Maven modules |
| Preparing the review | 1 s | 1 s | 3 s | 1 s |
| Writing the files, when the window first opens | 2 s | 3 s | 5 s | 2 s |
| Disk | 49 MB | 126 MB | 290 MB | 75 MB |
| First definition on both sides, after the window opens | 14 s | 12 s | 19 s to 38 s | 6 min |
| Later definitions, median | under 0.1 s | under 0.1 s | under 0.1 s | 0.1 s to 0.7 s |
| Memory of the language servers | 0.7 GB | 2 GB | 6.5 GB, 8 GB at times | 1.4 GB to 1.8 GB, 3.4 GB at times |
| Updating to new commits | 3 s | 4 s | 6 s | 4 s |
| Closing and removing the review | 2 s | 2 s | 3 s to 5 s | 2 s |

- The higher times for Go are for the first use, with empty caches. For Java, the Maven packages were already downloaded.
  Downloading them the first time took minutes more.
- With only one version open, Moby used 3.3 GB and Dubbo was ready in 47 s.
- Preparing reads what it can from your clone. From a shallow or partial clone it downloads both versions: 100 MB and 13 s for
  the repository of VS Code.
- The TypeScript server of VS Code stops when it needs more memory than `js/ts.tsserver.maxMemory` allows, 3 GB by default.
  The repository of VS Code, with 12,000 files, did not work, and neither did one version of it alone. Raising the limit to
  8 GB was not enough for both.

## Known limitations

**Files**

- Submodules are not part of the review, and Git LFS files are shown as pointers.
- VS Code opens files above 50 MB without sharing them with extensions, so code navigation does not work in them. It
  stops comparing after 5 seconds, when it shows a coarser difference.
- On macOS and Windows, files whose names differ only in case or accents, from another file or from a folder, are shown as
  committed, without code navigation.

**Navigation**

- **Find All References**, which opens its own view, is not limited to the side you are on. **Go to References** is.
- After Ctrl/Cmd+click the plain file remains as a step in the editor history.
- In a Maven build with several modules, the Java extension links each module to only one of the two versions. The review
  takes you to the same code on your side, but some definitions may not be found: in Dubbo, 2 of 10 on one side.
  Hovers and Ctrl/Cmd+click may show the other version.
- An installed library that imports a package of the same monorepo still sees the copy in your clone. So does a Python
  project installed in editable mode when the review does not contain the module at the top level.
- Workspace packages whose types come from a build are not resolved, because the review does not run builds.
- One Python environment is used per side, the one of the topmost folder with a lockfile or `requirements*.txt`. That can be
  the folder of the documentation, when the project itself has neither.
- JavaScript projects without a lockfile are left as they are.

**Trust**

- When a review was first opened in Restricted Mode and you trust a folder above it later, its files are already on disk
  when the extension asks.

**Comments**

- Text you have not sent, including the summary of a review, is lost when the window closes. **Finish Review** asks first,
  but closing the window does not.
- After the pull request gets new commits, new draft comments need an updated review, because GitHub would place them on the
  latest commit.

Creating and merging pull requests, editing code and applying suggestions are not supported.

## Development

- `npm ci && npm run build`, then F5 in VS Code, runs the extension from the source
- `npm run lint`
- `npm test`
- `npm run test:integration` runs the extension in a real VS Code
- `npm run test:languages -- rust` checks navigation in Rust with its real extension, on macOS or Linux. The projects are in
  `test/languages`, and `restricted` checks that nothing runs before the window is trusted. It copies the extensions
  installed on your machine and downloads the others, but the servers may write to your caches. On GitHub, the **Languages**
  workflow runs all of them when navigation changes, or by hand
- `npm run package` builds the `.vsix`
- `media/icon.png` comes from `media/icon.svg`. On macOS, `sips -s format png media/icon.svg --out media/icon.png` converts it

## License

GPL-3.0
