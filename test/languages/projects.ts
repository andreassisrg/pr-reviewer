import { committedSettings } from '../fixtures';

type Files = Record<string, string>;

/**
 * The same small program in each language. Both sides have `main`, which calls the only implementation of
 * an interface and a shared helper. The implementation exists on one side only.
 */
export interface Project {
  extensions: string[];
  files: { base: Files; head: Files };
  /** Settings of the user that the extension needs to work without asking. */
  settings?: Record<string, unknown>;
  /** Programs that have to be installed. */
  needs?: string[];
  /** Run in the clone before each commit, for the lockfile and packages that a real project has. */
  install?: string[];
  main: string;
  shared: string;
  interface?: string;
  /** The implementation: the file, how `main` creates it and the lines that declare the type and the method. */
  only: Record<'base' | 'head', { path: string; created: string; type: string; method: string }>;
  /** Left out where the implementation of an interface cannot be asked for. */
  call?: string;
  /** What `main` calls `shared` with, when it is not `helper()`. */
  helper?: string;
  /** False when the extension cannot find references. */
  references?: false;
  mixesSides?: boolean;
  /** Code in another module of the same build, which exists on both sides. */
  library?: { user: string; path: string };
}

/** Long enough for git not to take one implementation for a renamed version of the other. */
export const text = (name: string) => `${name} `.repeat(40);

function java(folder: string, extra: Files | ((name: string) => Files)): Project {
  const source = `${folder}src/main/java/demo`;
  const side = (name: string) => ({
    ...(typeof extra === 'function' ? extra(name) : extra),
    [`${source}/Main.java`]: `package demo;\n\npublic class Main {\n  Greeter greeter = new ${name}Greeter();\n  String greeting = greeter.greet();\n  int number = Shared.helper();\n}\n`,
    [`${source}/Greeter.java`]: 'package demo;\n\npublic interface Greeter {\n  String greet();\n}\n',
    [`${source}/${name}Greeter.java`]: `package demo;\n\npublic class ${name}Greeter implements Greeter {\n  public String greet() {\n    return "${text(name)}";\n  }\n}\n`,
    [`${source}/Shared.java`]: 'package demo;\n\npublic class Shared {\n  static int helper() {\n    return 1;\n  }\n}\n',
  });
  const only = (name: string) => ({
    path: `${source}/${name}Greeter.java`, created: `${name}Greeter()`, type: `class ${name}Greeter`, method: 'greet()',
  });
  return {
    extensions: ['redhat.java'],
    files: { base: side('Legacy'), head: side('Modern') },
    main: `${source}/Main.java`, shared: `${source}/Shared.java`, interface: `${source}/Greeter.java`,
    only: { base: only('Legacy'), head: only('Modern') },
    call: 'greet()',
    mixesSides: true,
  };
}

/** Two modules, with the same names on both sides. The pull request moves `run` further down. */
function mavenModules(): Project {
  const pom = (content: string) => `<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion>${content}</project>\n`;
  const names = (id: string) => `<groupId>demo</groupId><artifactId>${id}</artifactId><version>1</version>`;
  const user = 'app/src/main/java/demo/User.java';
  const path = 'lib/src/main/java/library/Tool.java';
  return {
    ...java('app/', (name) => ({
      'pom.xml': pom(`${names('parent')}<packaging>pom</packaging><modules><module>lib</module><module>app</module></modules>` +
        '<properties><maven.compiler.release>17</maven.compiler.release></properties>'),
      'lib/pom.xml': pom(`<parent>${names('parent')}</parent><artifactId>lib</artifactId>`),
      'app/pom.xml': pom(`<parent>${names('parent')}</parent><artifactId>app</artifactId><dependencies><dependency>${names('lib')}</dependency></dependencies>`),
      [user]: 'package demo;\n\npublic class User {\n  int number = library.Tool.run();\n}\n',
      [path]: `package library;\n\npublic class Tool {\n${name === 'Modern' ? '  // Added\n'.repeat(5) : ''}  public static int run() {\n    return 1;\n  }\n}\n`,
    })),
    library: { user, path },
  };
}

function go(): Project {
  const side = (name: string) => ({
    'go.mod': 'module example.com/demo\n\ngo 1.21\n',
    'main.go': `package demo\n\nvar greeter Greeter = ${name}Greeter{}\nvar greeting = greeter.Greet()\nvar number = helper()\n`,
    'greeter.go': 'package demo\n\ntype Greeter interface {\n\tGreet() string\n}\n',
    [`${name.toLowerCase()}.go`]: `package demo\n\ntype ${name}Greeter struct{}\n\nfunc (${name}Greeter) Greet() string {\n\treturn "${text(name)}"\n}\n`,
    'shared.go': 'package demo\n\nfunc helper() int {\n\treturn 1\n}\n',
  });
  const only = (name: string) => ({
    path: `${name.toLowerCase()}.go`, created: `${name}Greeter{}`, type: `type ${name}Greeter`, method: 'Greet()',
  });
  return {
    extensions: ['golang.go'],
    files: { base: side('Legacy'), head: side('Modern') },
    main: 'main.go', shared: 'shared.go', interface: 'greeter.go',
    only: { base: only('Legacy'), head: only('Modern') },
    call: 'Greet()',
  };
}

function python(): Project {
  const side = (name: string) => ({
    'app/__init__.py': '',
    'app/main.py': `from app import shared\nfrom app.greeter import Greeter\nfrom app.${name.toLowerCase()} import ${name}Greeter\n\ngreeter: Greeter = ${name}Greeter()\ngreeting = greeter.greet()\nnumber = shared.helper()\n`,
    'app/greeter.py': 'from abc import ABC, abstractmethod\n\n\nclass Greeter(ABC):\n    @abstractmethod\n    def greet(self) -> str: ...\n',
    [`app/${name.toLowerCase()}.py`]: `from app.greeter import Greeter\n\n\nclass ${name}Greeter(Greeter):\n    def greet(self) -> str:\n        return "${text(name)}"\n`,
    'app/shared.py': 'def helper() -> int:\n    return 1\n',
  });
  const only = (name: string) => ({
    path: `app/${name.toLowerCase()}.py`, created: `${name}Greeter()`, type: `class ${name}Greeter`, method: 'def greet',
  });
  return {
    extensions: ['ms-python.python', 'ms-python.vscode-pylance', 'ms-python.debugpy', 'ms-python.vscode-python-envs'],
    files: { base: side('Legacy'), head: side('Modern') },
    main: 'app/main.py', shared: 'app/shared.py', interface: 'app/greeter.py',
    only: { base: only('Legacy'), head: only('Modern') },
    call: 'greet()',
  };
}

/** Left by the Gradle build script, to tell whether the project's code ran. */
export const buildMarker = 'build-ran';

export const projects = {
  maven: java('', {
    'pom.xml': '<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion><groupId>demo</groupId>' +
      '<artifactId>app</artifactId><version>1</version><properties><maven.compiler.release>17</maven.compiler.release></properties></project>\n',
    '.vscode/settings.json': committedSettings,
  }),
  'maven-modules': mavenModules(),
  gradle: java('core/', {
    'settings.gradle': `rootProject.name = 'demo'\ninclude 'core'\nnew File(rootDir, '${buildMarker}').text = ''\n`,
    'core/build.gradle': "plugins { id 'java-library' }\n",
  }),
  go: go(),
  python: python(),
} satisfies Record<string, Project>;

export type Language = keyof typeof projects;
