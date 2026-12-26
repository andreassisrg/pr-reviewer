interface Language {
  name: string;
  /** What VS Code calls it. */
  ids: string[];
  /** For languages that VS Code only knows with an extension. */
  files?: RegExp;
  /** The one to suggest, and others that do the same. */
  extensions: [string, ...string[]];
}

const languages: Language[] = [
  { name: 'Go', ids: ['go'], extensions: ['golang.go'] },
  { name: 'Python', ids: ['python'], extensions: ['ms-python.python'] },
  { name: 'Java', ids: ['java'], extensions: ['redhat.java'] },
  { name: 'C and C++', ids: ['c', 'cpp'], extensions: ['ms-vscode.cpptools', 'llvm-vs-code-extensions.vscode-clangd'] },
  { name: 'C#', ids: ['csharp'], extensions: ['ms-dotnettools.csharp'] },
  { name: 'PHP', ids: ['php'], extensions: ['bmewburn.vscode-intelephense-client'] },
  { name: 'Ruby', ids: ['ruby'], extensions: ['Shopify.ruby-lsp'] },
  { name: 'Rust', ids: ['rust'], extensions: ['rust-lang.rust-analyzer'] },
  { name: 'Kotlin', ids: ['kotlin'], files: /\.kts?$/, extensions: ['JetBrains.kotlin-server'] },
  { name: 'Swift', ids: ['swift'], extensions: ['swiftlang.swift-vscode'] },
  { name: 'Dart', ids: ['dart'], extensions: ['Dart-Code.dart-code'] },
  { name: 'Scala', ids: ['scala'], files: /\.(?:scala|sbt)$/, extensions: ['scalameta.metals'] },
  { name: 'Lua', ids: ['lua'], extensions: ['sumneko.lua'] },
  { name: 'Elixir', ids: ['elixir'], files: /\.exs?$/, extensions: ['JakeBecker.elixir-ls'] },
  { name: 'Haskell', ids: ['haskell'], files: /\.hs$/, extensions: ['haskell.haskell'] },
  { name: 'R', ids: ['r'], extensions: ['REditorSupport.r'] },
  { name: 'Julia', ids: ['julia'], extensions: ['julialang.language-julia'] },
  { name: 'Perl', ids: ['perl'], extensions: ['bscan.perlnavigator'] },
  { name: 'Vue', ids: ['vue'], files: /\.vue$/, extensions: ['Vue.volar'] },
  { name: 'Svelte', ids: ['svelte'], files: /\.svelte$/, extensions: ['svelte.svelte-vscode'] },
  { name: 'Terraform', ids: ['terraform'], files: /\.tf$/, extensions: ['hashicorp.terraform'] },
  { name: 'Shell script', ids: ['shellscript'], extensions: ['mads-hartmann.bash-ide-vscode'] },
  { name: 'Zig', ids: ['zig'], files: /\.zig$/, extensions: ['ziglang.vscode-zig'] },
  { name: 'PowerShell', ids: ['powershell'], extensions: ['ms-vscode.PowerShell'] },
];

export function findLanguage(id: string, path: string): Language | undefined {
  return languages.find(({ ids, files }) => ids.includes(id) || files?.test(path));
}
