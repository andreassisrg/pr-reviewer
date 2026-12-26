import { text, type Project } from './projects';

interface Sample {
  extensions?: string[];
  settings?: Record<string, unknown>;
  needs?: string[];
  install?: string[];
  /** The files of one side. `Name` is Legacy or Modern, and `name` the same in lower case. */
  files: (Name: string, name: string) => Record<string, string>;
  main: string;
  shared: string;
  path: (Name: string, name: string) => string;
  created: (Name: string, name: string) => string;
  type: (Name: string, name: string) => string;
  /** The declaration of the implementation. Left out where the language or its extension has no such request. */
  method?: string;
  call?: string;
  helper?: string;
  references?: false;
}

function sample({ files, path, created, type, method, call, ...rest }: Sample): Project {
  const only = (Name: string) => {
    const name = Name.toLowerCase();
    return { path: path(Name, name), created: created(Name, name), type: type(Name, name), method: method ?? '' };
  };
  return {
    ...rest,
    extensions: rest.extensions ?? [],
    files: { base: files('Legacy', 'legacy'), head: files('Modern', 'modern') },
    only: { base: only('Legacy'), head: only('Modern') },
    call: method ? call ?? 'greet()' : undefined,
  };
}

const script = (extension: 'ts' | 'js', typed: boolean) => sample({
  files: (Name, name) => ({
    [`${extension}config.json`]: '{ "compilerOptions": { "module": "esnext", "moduleResolution": "bundler", "strict": true } }\n',
    [`main.${extension}`]: `import { ${Name}Greeter } from './${name}';\nimport * as shared from './shared';\n` +
      `${typed ? "import type { Greeter } from './greeter';\n" : ''}\nexport const greeter${typed ? ': Greeter' : ''} = new ${Name}Greeter();\nexport const greeting = greeter.greet();\nexport const number = shared.helper();\n`,
    ...(typed && { [`greeter.${extension}`]: 'export interface Greeter {\n  greet(): string;\n}\n' }),
    [`${name}.${extension}`]: `${typed ? "import type { Greeter } from './greeter';\n\n" : ''}export class ${Name}Greeter${typed ? ' implements Greeter' : ''} {\n  greet() {\n    return '${text(Name)}';\n  }\n}\n`,
    [`shared.${extension}`]: 'export function helper() {\n  return 1;\n}\n',
  }),
  main: `main.${extension}`, shared: `shared.${extension}`,
  path: (_, name) => `${name}.${extension}`, created: (Name) => `${Name}Greeter()`, type: (Name) => `class ${Name}Greeter`,
  ...(typed && { method: 'greet()' }),
});

/** Components, whose scripts use modules that only exist on one side. */
const component = (extension: 'vue' | 'svelte', id: string, settings: Record<string, unknown>) => sample({
  extensions: [id], settings, install: ['npm', 'install', '--ignore-scripts', '--no-audit', '--no-fund'],
  files: (_, name) => ({
    '.gitignore': 'node_modules\n',
    'package.json': `{ "name": "demo", "private": true, "type": "module", "dependencies": { "${extension}": "${extension === 'vue' ? '^3.5.0' : '^5.0.0'}" } }\n`,
    'tsconfig.json': `{ "compilerOptions": { "module": "esnext", "moduleResolution": "bundler", "strict": true }, "include": ["src/**/*.ts", "src/**/*.${extension}"] }\n`,
    [`src/Main.${extension}`]: `<script ${extension === 'vue' ? 'setup ' : ''}lang="ts">\nimport * as ${name} from './${name}';\nimport * as shared from './shared';\n\nconst greeting = ${name}.${name}Greeting();\nconst number = shared.helper();\n</script>\n\n` +
      (extension === 'vue' ? '<template>\n  <p>{{ greeting }} {{ number }}</p>\n</template>\n' : '<p>{greeting} {number}</p>\n'),
    [`src/${name}.ts`]: `export function ${name}Greeting(): string {\n  return '${text(name)}';\n}\n`,
    'src/shared.ts': 'export function helper(): number {\n  return 1;\n}\n',
  }),
  main: `src/Main.${extension}`, shared: 'src/shared.ts',
  path: (_, name) => `src/${name}.ts`, created: (_, name) => `${name}Greeting()`, type: (_, name) => `function ${name}Greeting`,
});

const c = (options: Partial<Sample>) => sample({
  ...options,
  files: (_, name) => ({
    'main.c': `#include "${name}.h"\n#include "shared.h"\n\nint main(void) {\n  const char *greeting = ${name}_greet();\n  return greeting[0] + helper();\n}\n`,
    [`${name}.h`]: `#pragma once\n\nstatic inline const char *${name}_greet(void) {\n  return "${text(name)}";\n}\n`,
    'shared.h': '#pragma once\n\nstatic inline int helper(void) {\n  return 1;\n}\n',
  }),
  main: 'main.c', shared: 'shared.h',
  path: (_, name) => `${name}.h`, created: (_, name) => `${name}_greet()`, type: (_, name) => `*${name}_greet`,
});

const cpp = (options: Partial<Sample>) => sample({
  ...options,
  files: (Name, name) => ({
    'main.cpp': `#include "${name}.h"\n#include "shared.h"\n\nint main() {\n  demo::${Name}Greeter greeter;\n  return greeter.greet()[0] + demo::helper();\n}\n`,
    'greeter.h': '#pragma once\n\nnamespace demo {\nclass Greeter {\npublic:\n  virtual const char *greet() const = 0;\n};\n}\n',
    [`${name}.h`]: `#pragma once\n\n#include "greeter.h"\n\nnamespace demo {\nclass ${Name}Greeter : public Greeter {\npublic:\n  const char *greet() const override { return "${text(Name)}"; }\n};\n}\n`,
    'shared.h': '#pragma once\n\nnamespace demo {\ninline int helper() {\n  return 1;\n}\n}\n',
  }),
  main: 'main.cpp', shared: 'shared.h',
  path: (_, name) => `${name}.h`, created: (Name) => `${Name}Greeter greeter`, type: (Name) => `class ${Name}Greeter`,
});

const kotlin = sample({
  extensions: ['JetBrains.kotlin-server'], needs: ['java'],
  // It asks for both before it starts.
  settings: { 'intellij.region': 'americas', 'intellij.dataSharing': 'none' },
  files: (Name) => ({
    'pom.xml': '<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion><groupId>demo</groupId><artifactId>app</artifactId><version>1</version>' +
      '<dependencies><dependency><groupId>org.jetbrains.kotlin</groupId><artifactId>kotlin-stdlib</artifactId><version>2.2.0</version></dependency></dependencies>' +
      '<build><sourceDirectory>src/main/kotlin</sourceDirectory><plugins><plugin><groupId>org.jetbrains.kotlin</groupId><artifactId>kotlin-maven-plugin</artifactId><version>2.2.0</version>' +
      '<executions><execution><id>compile</id><goals><goal>compile</goal></goals></execution></executions></plugin></plugins></build></project>\n',
    'src/main/kotlin/demo/Main.kt': `package demo\n\nval greeter: Greeter = ${Name}Greeter()\nval greeting = greeter.greet()\nval number = helper()\n`,
    'src/main/kotlin/demo/Greeter.kt': 'package demo\n\ninterface Greeter {\n    fun greet(): String\n}\n',
    [`src/main/kotlin/demo/${Name}Greeter.kt`]: `package demo\n\nclass ${Name}Greeter : Greeter {\n    override fun greet(): String = "${text(Name)}"\n}\n`,
    'src/main/kotlin/demo/Shared.kt': 'package demo\n\nfun helper(): Int = 1\n',
  }),
  main: 'src/main/kotlin/demo/Main.kt', shared: 'src/main/kotlin/demo/Shared.kt',
  path: (Name) => `src/main/kotlin/demo/${Name}Greeter.kt`, created: (Name) => `${Name}Greeter()`, type: (Name) => `class ${Name}Greeter`,
  method: 'greet()',
});

/** Without a compilation database, which repositories rarely include, it only finds references in files that are open. */
const clangd: Partial<Sample> = {
  extensions: ['llvm-vs-code-extensions.vscode-clangd'], settings: { 'clangd.path': 'clangd' }, needs: ['clangd'], references: false,
};

const csproj = '<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <TargetFramework>net10.0</TargetFramework>\n  </PropertyGroup>\n</Project>\n';

/** Checked with the extension that the README names for each language, downloaded when it is not installed. */
export const otherProjects = {
  typescript: script('ts', true),
  javascript: script('js', false),
  // The welcome page of Vue opens once, over what is on screen.
  vue: component('vue', 'Vue.volar', { 'vue.welcome.show': false }),
  // The extension offers to turn this on. Without it, TypeScript does not know who uses it in a component.
  svelte: component('svelte', 'svelte.svelte-vscode', { 'svelte.enable-ts-plugin': true }),
  c: c({ extensions: ['ms-vscode.cpptools'] }),
  cpp: cpp({ extensions: ['ms-vscode.cpptools'] }),
  'c-clangd': c(clangd),
  'cpp-clangd': cpp(clangd),
  csharp: sample({
    extensions: ['ms-dotnettools.csharp'], needs: ['dotnet'],
    files: (Name) => ({
      // As in most repositories. The extension only opens one solution by itself.
      'Demo.slnx': '<Solution>\n  <Project Path="Demo/Demo.csproj" />\n  <Project Path="Library/Library.csproj" />\n</Solution>\n',
      'Library/Library.csproj': csproj,
      'Library/Shared.cs': 'namespace Library;\n\npublic static class Shared\n{\n    public static int Helper() => 1;\n}\n',
      'Demo/Demo.csproj': csproj.replace('</Project>', '  <ItemGroup>\n    <ProjectReference Include="../Library/Library.csproj" />\n  </ItemGroup>\n</Project>'),
      'Demo/Main.cs': `namespace Demo;\n\npublic class Main\n{\n    static IGreeter greeter = new ${Name}Greeter();\n    string greeting = greeter.Greet();\n    int number = Library.Shared.Helper();\n}\n`,
      'Demo/IGreeter.cs': 'namespace Demo;\n\npublic interface IGreeter\n{\n    string Greet();\n}\n',
      [`Demo/${Name}Greeter.cs`]: `namespace Demo;\n\npublic class ${Name}Greeter : IGreeter\n{\n    public string Greet() => "${text(Name)}";\n}\n`,
    }),
    main: 'Demo/Main.cs', shared: 'Library/Shared.cs', helper: 'Helper',
    path: (Name) => `Demo/${Name}Greeter.cs`, created: (Name) => `${Name}Greeter()`, type: (Name) => `class ${Name}Greeter`,
    method: 'Greet()', call: 'Greet()',
  }),
  php: sample({
    extensions: ['bmewburn.vscode-intelephense-client'],
    files: (Name) => ({
      'composer.json': '{ "autoload": { "psr-4": { "Demo\\\\": "src/" } } }\n',
      'src/Main.php': `<?php\n\nnamespace Demo;\n\n$greeter = new ${Name}Greeter();\n$greeting = $greeter->greet();\n$number = Shared::helper();\n`,
      'src/Greeter.php': '<?php\n\nnamespace Demo;\n\ninterface Greeter\n{\n    public function greet(): string;\n}\n',
      [`src/${Name}Greeter.php`]: `<?php\n\nnamespace Demo;\n\nclass ${Name}Greeter implements Greeter\n{\n    public function greet(): string\n    {\n        return '${text(Name)}';\n    }\n}\n`,
      'src/Shared.php': '<?php\n\nnamespace Demo;\n\nclass Shared\n{\n    public static function helper(): int\n    {\n        return 1;\n    }\n}\n',
    }),
    main: 'src/Main.php', shared: 'src/Shared.php',
    path: (Name) => `src/${Name}Greeter.php`, created: (Name) => `${Name}Greeter()`, type: (Name) => `class ${Name}Greeter`,
  }),
  ruby: sample({
    extensions: ['Shopify.ruby-lsp'], settings: { 'rubyLsp.rubyVersionManager': { identifier: 'none' } }, needs: ['ruby', 'bundle'], install: ['bundle', 'lock'],
    files: (Name, name) => ({
      Gemfile: "source 'https://rubygems.org'\n",
      'lib/main.rb': `require_relative '${name}_greeter'\nrequire_relative 'shared'\n\ngreeter = Demo::${Name}Greeter.new\ngreeting = greeter.greet\nnumber = Demo::Shared.helper()\n`,
      [`lib/${name}_greeter.rb`]: `module Demo\n  class ${Name}Greeter\n    def greet\n      '${text(Name)}'\n    end\n  end\nend\n`,
      'lib/shared.rb': 'module Demo\n  class Shared\n    def self.helper\n      1\n    end\n  end\nend\n',
    }),
    main: 'lib/main.rb', shared: 'lib/shared.rb',
    path: (_, name) => `lib/${name}_greeter.rb`, created: (Name) => `${Name}Greeter.new`, type: (Name) => `class ${Name}Greeter`,
  }),
  rust: sample({
    extensions: ['rust-lang.rust-analyzer'], needs: ['cargo'],
    files: (Name, name) => ({
      'Cargo.toml': '[package]\nname = "demo"\nversion = "0.1.0"\nedition = "2021"\n',
      'src/main.rs': `mod greeter;\nmod ${name};\nmod shared;\n\nuse greeter::Greeter;\n\nfn main() {\n    let greeter: &dyn Greeter = &${name}::${Name}Greeter {};\n    println!("{}", greeter.greet());\n    let _number = shared::helper();\n}\n`,
      'src/greeter.rs': 'pub trait Greeter {\n    fn greet(&self) -> String;\n}\n',
      [`src/${name}.rs`]: `use crate::greeter::Greeter;\n\npub struct ${Name}Greeter {}\n\nimpl Greeter for ${Name}Greeter {\n    fn greet(&self) -> String {\n        "${text(Name)}".to_string()\n    }\n}\n`,
      'src/shared.rs': 'pub fn helper() -> i32 {\n    1\n}\n',
    }),
    main: 'src/main.rs', shared: 'src/shared.rs',
    path: (_, name) => `src/${name}.rs`, created: (Name) => `${Name}Greeter {}`, type: (Name) => `struct ${Name}Greeter`,
    method: 'fn greet',
  }),
  kotlin,
  swift: sample({
    extensions: ['swiftlang.swift-vscode'], needs: ['swift'],
    files: (Name) => ({
      'Package.swift': '// swift-tools-version:5.9\nimport PackageDescription\n\nlet package = Package(name: "Demo", targets: [.target(name: "Demo")])\n',
      'Sources/Demo/Main.swift': `let greeter: any Greeter = ${Name}Greeter()\nlet greeting = greeter.greet()\nlet number = helper()\n`,
      'Sources/Demo/Greeter.swift': 'protocol Greeter: Sendable {\n    func greet() -> String\n}\n',
      [`Sources/Demo/${Name}Greeter.swift`]: `struct ${Name}Greeter: Greeter {\n    func greet() -> String {\n        "${text(Name)}"\n    }\n}\n`,
      'Sources/Demo/Shared.swift': 'func helper() -> Int {\n    1\n}\n',
    }),
    main: 'Sources/Demo/Main.swift', shared: 'Sources/Demo/Shared.swift',
    path: (Name) => `Sources/Demo/${Name}Greeter.swift`, created: (Name) => `${Name}Greeter()`, type: (Name) => `struct ${Name}Greeter`,
    method: 'greet()',
  }),
  dart: sample({
    extensions: ['Dart-Code.dart-code'], needs: ['dart'],
    files: (Name, name) => ({
      'pubspec.yaml': "name: demo\nenvironment:\n  sdk: '^3.0.0'\n",
      'lib/main.dart': `import 'greeter.dart';\nimport '${name}.dart';\nimport 'shared.dart';\n\nfinal Greeter greeter = ${Name}Greeter();\nfinal greeting = greeter.greet();\nfinal number = helper();\n`,
      'lib/greeter.dart': 'abstract class Greeter {\n  String greet();\n}\n',
      [`lib/${name}.dart`]: `import 'greeter.dart';\n\nclass ${Name}Greeter implements Greeter {\n  @override\n  String greet() => '${text(Name)}';\n}\n`,
      'lib/shared.dart': 'int helper() => 1;\n',
    }),
    main: 'lib/main.dart', shared: 'lib/shared.dart',
    path: (_, name) => `lib/${name}.dart`, created: (Name) => `${Name}Greeter()`, type: (Name) => `class ${Name}Greeter`,
    method: 'greet()',
  }),
  scala: sample({
    // Otherwise Metals asks before it imports each build.
    extensions: ['scalameta.metals'], settings: { 'metals.autoImportBuilds': 'all' }, needs: ['java'],
    files: (Name) => ({
      'build.sbt': 'scalaVersion := "3.3.6"\n',
      'project/build.properties': 'sbt.version=1.11.7\n',
      'src/main/scala/demo/Main.scala': `package demo\n\nobject Main {\n  val greeter: Greeter = new ${Name}Greeter()\n  val greeting: String = greeter.greet()\n  val number: Int = Shared.helper()\n}\n`,
      'src/main/scala/demo/Greeter.scala': 'package demo\n\ntrait Greeter {\n  def greet(): String\n}\n',
      [`src/main/scala/demo/${Name}Greeter.scala`]: `package demo\n\nclass ${Name}Greeter extends Greeter {\n  def greet(): String = "${text(Name)}"\n}\n`,
      'src/main/scala/demo/Shared.scala': 'package demo\n\nobject Shared {\n  def helper(): Int = 1\n}\n',
    }),
    main: 'src/main/scala/demo/Main.scala', shared: 'src/main/scala/demo/Shared.scala',
    path: (Name) => `src/main/scala/demo/${Name}Greeter.scala`, created: (Name) => `${Name}Greeter()`, type: (Name) => `class ${Name}Greeter`,
    method: 'greet()',
  }),
  lua: sample({
    extensions: ['sumneko.lua'],
    files: (_, name) => ({
      'main.lua': `local ${name} = require('${name}')\nlocal shared = require('shared')\n\nlocal greeting = ${name}.${name}_greet()\nlocal number = shared.helper()\n\nreturn { greeting, number }\n`,
      [`${name}.lua`]: `local M = {}\n\nfunction M.${name}_greet()\n  return '${text(name)}'\nend\n\nreturn M\n`,
      'shared.lua': 'local M = {}\n\nfunction M.helper()\n  return 1\nend\n\nreturn M\n',
    }),
    main: 'main.lua', shared: 'shared.lua',
    path: (_, name) => `${name}.lua`, created: (_, name) => `${name}_greet()`, type: (_, name) => `M.${name}_greet`,
  }),
  elixir: sample({
    extensions: ['JakeBecker.elixir-ls'], needs: ['mix'],
    files: (Name, name) => ({
      'mix.exs': 'defmodule Demo.MixProject do\n  use Mix.Project\n\n  def project do\n    [app: :demo, version: "0.1.0"]\n  end\nend\n',
      'lib/main.ex': `defmodule Demo.Main do\n  def greeting, do: Demo.${Name}Greeter.${name}_greet()\n  def number, do: Demo.Shared.helper()\nend\n`,
      [`lib/${name}_greeter.ex`]: `defmodule Demo.${Name}Greeter do\n  def ${name}_greet do\n    "${text(Name)}"\n  end\nend\n`,
      'lib/shared.ex': 'defmodule Demo.Shared do\n  def helper do\n    1\n  end\nend\n',
    }),
    main: 'lib/main.ex', shared: 'lib/shared.ex',
    path: (_, name) => `lib/${name}_greeter.ex`, created: (_, name) => `${name}_greet()`, type: (_, name) => `def ${name}_greet`,
  }),
  haskell: sample({
    extensions: ['haskell.haskell'], settings: { 'haskell.manageHLS': 'GHCup', 'haskell.promptBeforeDownloads': false }, needs: ['ghcup'],
    files: (Name, name) => ({
      'demo.cabal': `cabal-version: 2.4\nname: demo\nversion: 0.1.0.0\n\nlibrary\n  exposed-modules: Main2, ${Name}, Shared\n  hs-source-dirs: src\n  build-depends: base\n  default-language: Haskell2010\n`,
      'src/Main2.hs': `module Main2 where\n\nimport ${Name}\nimport Shared\n\ngreeting :: String\ngreeting = ${name}Greet 1\n\nnumber :: Int\nnumber = helper 1\n`,
      [`src/${Name}.hs`]: `module ${Name} where\n\n${name}Greet :: Int -> String\n${name}Greet _ = "${text(Name)}"\n`,
      'src/Shared.hs': 'module Shared where\n\nhelper n = n\n',
    }),
    main: 'src/Main2.hs', shared: 'src/Shared.hs', helper: 'helper 1',
    path: (Name) => `src/${Name}.hs`, created: (_, name) => `${name}Greet 1`, type: (_, name) => `${name}Greet _`,
  }),
  r: sample({
    extensions: ['REditorSupport.r'], needs: ['R'],
    files: (_, name) => ({
      DESCRIPTION: 'Package: demo\nVersion: 0.1.0\nTitle: Demo\n',
      NAMESPACE: '',
      'R/main.R': `run <- function() {\n  greeting <- ${name}_greet()\n  number <- helper()\n  c(greeting, number)\n}\n`,
      [`R/${name}.R`]: `${name}_greet <- function() {\n  "${text(name)}"\n}\n`,
      'R/shared.R': 'helper <- function() {\n  1\n}\n',
    }),
    main: 'R/main.R', shared: 'R/shared.R',
    path: (_, name) => `R/${name}.R`, created: (_, name) => `${name}_greet()`, type: (_, name) => `${name}_greet <-`,
  }),
  julia: sample({
    extensions: ['julialang.language-julia'], needs: ['julia'],
    files: (_, name) => ({
      'Project.toml': 'name = "Demo"\nuuid = "7876af07-990d-54b4-ab0e-23690620f79a"\nversion = "0.1.0"\n',
      'src/Demo.jl': `module Demo\n\ninclude("shared.jl")\ninclude("${name}.jl")\ninclude("main.jl")\n\nend\n`,
      'src/main.jl': `greeting = ${name}_greet()\nnumber = helper()\n`,
      [`src/${name}.jl`]: `function ${name}_greet()\n    return "${text(name)}"\nend\n`,
      'src/shared.jl': 'function helper()\n    return 1\nend\n',
    }),
    main: 'src/main.jl', shared: 'src/shared.jl',
    path: (_, name) => `src/${name}.jl`, created: (_, name) => `${name}_greet()`, type: (_, name) => `function ${name}_greet`,
  }),
  perl: sample({
    extensions: ['bscan.perlnavigator'], needs: ['perl'],
    files: (Name) => ({
      'lib/Demo/Main.pm': `package Demo::Main;\nuse strict;\nuse warnings;\nuse Demo::${Name};\nuse Demo::Shared;\n\nmy $greeting = Demo::${Name}::greet();\nmy $number = Demo::Shared::helper();\n\n1;\n`,
      [`lib/Demo/${Name}.pm`]: `package Demo::${Name};\nuse strict;\nuse warnings;\n\nsub greet {\n    return "${text(Name)}";\n}\n\n1;\n`,
      'lib/Demo/Shared.pm': 'package Demo::Shared;\nuse strict;\nuse warnings;\n\nsub helper {\n    return 1;\n}\n\n1;\n',
    }),
    main: 'lib/Demo/Main.pm', shared: 'lib/Demo/Shared.pm',
    path: (Name) => `lib/Demo/${Name}.pm`, created: () => 'greet()', type: () => 'sub greet',
    references: false,
  }),
  terraform: sample({
    extensions: ['hashicorp.terraform'],
    files: (_, name) => ({
      'main.tf': `output "greeting" {\n  value = var.${name}_greeting\n}\n\noutput "number" {\n  value = var.helper\n}\n`,
      [`${name}.tf`]: `variable "${name}_greeting" {\n  type    = string\n  default = "${text(name)}"\n}\n`,
      'shared.tf': 'variable "helper" {\n  type    = number\n  default = 1\n}\n',
    }),
    main: 'main.tf', shared: 'shared.tf', helper: 'var.helper',
    path: (_, name) => `${name}.tf`, created: (_, name) => `var.${name}_greeting`, type: (_, name) => `variable "${name}_greeting"`,
  }),
  bash: sample({
    extensions: ['mads-hartmann.bash-ide-vscode'],
    files: (_, name) => ({
      'main.sh': `#!/usr/bin/env bash\nsource ./${name}.sh\nsource ./shared.sh\n\n${name}_greet "you"\nhelper "you"\n`,
      [`${name}.sh`]: `#!/usr/bin/env bash\n\n${name}_greet() {\n  echo "${text(name)}"\n}\n`,
      'shared.sh': '#!/usr/bin/env bash\n\nhelper() {\n  echo 1\n}\n',
    }),
    main: 'main.sh', shared: 'shared.sh', helper: 'helper "you"',
    path: (_, name) => `${name}.sh`, created: (_, name) => `${name}_greet "you"`, type: (_, name) => `${name}_greet()`,
  }),
  zig: sample({
    extensions: ['ziglang.vscode-zig'], settings: { 'zig.zls.enabled': 'on' },
    files: (Name, name) => ({
      'src/main.zig': `const ${name} = @import("${name}.zig");\nconst shared = @import("shared.zig");\n\npub fn main() void {\n    _ = ${name}.${name}Greet();\n    _ = shared.helper();\n}\n`,
      [`src/${name}.zig`]: `pub fn ${name}Greet() []const u8 {\n    return "${text(Name)}";\n}\n`,
      'src/shared.zig': 'pub fn helper() i32 {\n    return 1;\n}\n',
    }),
    main: 'src/main.zig', shared: 'src/shared.zig',
    path: (_, name) => `src/${name}.zig`, created: (_, name) => `${name}Greet()`, type: (_, name) => `fn ${name}Greet`,
  }),
  powershell: sample({
    extensions: ['ms-vscode.PowerShell'], needs: ['pwsh'],
    files: (Name, name) => ({
      'main.ps1': `. $PSScriptRoot/${name}.ps1\n. $PSScriptRoot/shared.ps1\n\n$greeting = Get-${Name}Greeting -Name you\n$number = Get-Helper -Name you\n`,
      [`${name}.ps1`]: `function Get-${Name}Greeting {\n    param($Name)\n    "${text(Name)}"\n}\n`,
      'shared.ps1': 'function Get-Helper {\n    param($Name)\n    1\n}\n',
    }),
    main: 'main.ps1', shared: 'shared.ps1', helper: 'Get-Helper',
    path: (_, name) => `${name}.ps1`, created: (Name) => `Get-${Name}Greeting -Name`, type: (Name) => `function Get-${Name}Greeting`,
  }),
} satisfies Record<string, Project>;
