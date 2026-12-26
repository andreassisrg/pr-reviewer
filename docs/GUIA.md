# Guia do PR Reviewer

Como instalar, usar e publicar a extensão. A referência completa, com limites e desempenho, está no [README](../README.md), em inglês.

- [Instalar](#instalar)
- [Revisar seu primeiro PR](#revisar-seu-primeiro-pr)
- [Navegar pelo código](#navegar-pelo-código)
- [Comentar e enviar a revisão](#comentar-e-enviar-a-revisão)
- [Atualizar e finalizar](#atualizar-e-finalizar)
- [Linguagens](#linguagens)
- [Quando algo não funciona](#quando-algo-não-funciona)
- [Publicar no Marketplace](#publicar-no-marketplace)
- [Conferir uma mudança antes de publicar](#conferir-uma-mudança-antes-de-publicar)

## Instalar

Você precisa do VS Code 1.148 ou mais novo, do Git, do Node.js 22 ou mais novo (só para gerar o pacote) e de um clone local do repositório que vai revisar.

Na pasta deste projeto:

```sh
npm ci
npm run package
code --install-extension pr-reviewer-0.1.0.vsix
```

Se preferir, em vez do último comando, abra a paleta do VS Code (`Cmd+Shift+P` ou `Ctrl+Shift+P`), escolha **Extensions: Install from VSIX...** e selecione o arquivo.

Para trocar por uma versão que você acabou de gerar, repita os dois últimos comandos e recarregue a janela com **Developer: Reload Window**. Se o número da versão não mudou, acrescente `--force` ao último.

## Revisar seu primeiro PR

1. Abra no VS Code a pasta do seu clone.
2. Clique no ícone **PR Reviewer** na barra lateral e depois em **Sign In**. O próprio VS Code faz o login no GitHub.
3. Escolha um PR na lista. Ela separa os que esperam sua revisão, os que você criou e todos os abertos. Para abrir pelo número, inclusive um PR já fechado, use **PR Reviewer: Open Pull Request for Review...** na paleta.
4. A revisão abre em outra janela: a versão antiga à esquerda e a do PR à direita. Verde é o que entrou, vermelho é o que saiu.
5. Um aviso diz que a navegação está desligada, porque a janela ainda não é confiável. Se você confia no autor, clique em **Manage Workspace Trust** e depois em **Trust**.

> **Por que ele pergunta?** O PR é código de outra pessoa. Para navegar, as extensões de linguagem precisam analisá-lo, e algumas executam partes dele, como os scripts do Gradle. Ler e comentar funciona sem confiar.

Seu clone, sua branch e suas mudanças não são alterados. A revisão usa uma cópia separada, só de leitura.

## Navegar pelo código

Funciona dos dois lados, com os atalhos de sempre:

| O que fazer | macOS | Windows e Linux |
|---|---|---|
| Ir para a definição | `F12` ou `Cmd`+clique | `F12` ou `Ctrl`+clique |
| Ir para a implementação | `Cmd+F12` | `Ctrl+F12` |
| Ver as referências | `Shift+F12` | `Shift+F12` |
| Voltar | `Ctrl+-` | `Alt+←` (no Linux, `Ctrl+Alt+-`) |

A busca acontece no lado em que está o cursor, e o destino abre comparado com o outro lado:

- O código existe nos dois lados: você vê as duas versões.
- Só existe no lado novo: o lado antigo fica vazio.
- Só existe no lado antigo: o lado novo fica vazio.
- É de uma biblioteca: abre como um arquivo comum.

A lista **Changed Files** mostra os arquivos do PR: verde para adicionado, vermelho para apagado, amarelo para modificado e azul para renomeado. As setas no topo dela passam para o próximo arquivo ou o anterior.

Se o projeto usa pacotes de JavaScript, TypeScript ou Python e o seu clone não tem os mesmos instalados, a extensão oferece instalá-los só para a revisão. Ela mostra os comandos antes e avisa que podem executar código do PR. Para rever essa pergunta, use **PR Reviewer: Install Dependencies...**.

## Comentar e enviar a revisão

1. Clique no **+** ao lado do número da linha. Para comentar várias linhas, selecione-as antes.
2. Escreva e escolha:
   - **Start Review** guarda o comentário como rascunho no GitHub. Ninguém o vê até você enviar a revisão.
   - **Add Comment** publica na hora.
   - **Add to Review** aparece no lugar dos dois quando você já tem uma revisão em rascunho.
3. Para terminar, use **PR Reviewer: Submit Review...**, que também está na barra de status. Escolha aprovar, pedir mudanças ou só comentar.

Você também pode responder, resolver e reabrir conversas. No seu próprio PR, o GitHub só deixa comentar.

> **Cuidado:** texto que você digitou e não enviou se perde se a janela for fechada diretamente. **Finish Review** avisa antes.

## Atualizar e finalizar

- **PR Reviewer: Update Review** traz os commits novos. A extensão avisa quando eles existem, e nada muda até você aceitar.
- **PR Reviewer: Finish Review** fecha a janela e apaga a cópia usada na revisão.
- **Reviews on This Computer**, na janela do seu projeto, lista as revisões que ainda ocupam disco. Dali você remove as de PRs já fechados.

## Linguagens

A navegação vem da extensão de cada linguagem, a mesma que você usa no dia a dia. Quando ela falta, o PR Reviewer oferece mostrá-la ao não encontrar um resultado.

| Linguagem | Extensão | Precisa ter instalado | Definição | Referências | Implementação |
|---|---|---|---|---|---|
| TypeScript | já vem no VS Code | - | sim | sim | sim |
| JavaScript | já vem no VS Code | - | sim | sim | - |
| Python | [`ms-python.python`](https://marketplace.visualstudio.com/items?itemName=ms-python.python) + [`ms-python.vscode-pylance`](https://marketplace.visualstudio.com/items?itemName=ms-python.vscode-pylance) | - | sim | sim | sim |
| Java | [`redhat.java`](https://marketplace.visualstudio.com/items?itemName=redhat.java) | - | sim | sim | sim |
| Go | [`golang.go`](https://marketplace.visualstudio.com/items?itemName=golang.go) | `gopls` | sim | sim | sim |
| C, C++ | [`ms-vscode.cpptools`](https://marketplace.visualstudio.com/items?itemName=ms-vscode.cpptools) | - | sim | sim | - |
| C# | [`ms-dotnettools.csharp`](https://marketplace.visualstudio.com/items?itemName=ms-dotnettools.csharp) | .NET SDK | sim | sim | sim |
| PHP | [`bmewburn.vscode-intelephense-client`](https://marketplace.visualstudio.com/items?itemName=bmewburn.vscode-intelephense-client) | - | sim | sim | ¹ |
| Ruby | [`Shopify.ruby-lsp`](https://marketplace.visualstudio.com/items?itemName=Shopify.ruby-lsp) | Ruby 3 ² | sim | sim | - |
| Rust | [`rust-lang.rust-analyzer`](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer) | Rust | sim | sim | sim |
| Kotlin | [`JetBrains.kotlin-server`](https://marketplace.visualstudio.com/items?itemName=JetBrains.kotlin-server) | Java | sim | sim | sim |
| Swift | [`swiftlang.swift-vscode`](https://marketplace.visualstudio.com/items?itemName=swiftlang.swift-vscode) | Swift | sim | sim | sim |
| Dart | [`Dart-Code.dart-code`](https://marketplace.visualstudio.com/items?itemName=Dart-Code.dart-code) | Dart SDK | sim | sim | sim |
| Scala | [`scalameta.metals`](https://marketplace.visualstudio.com/items?itemName=scalameta.metals) | Java | sim | sim | sim |
| Lua | [`sumneko.lua`](https://marketplace.visualstudio.com/items?itemName=sumneko.lua) | - | sim | sim | - |
| Elixir | [`JakeBecker.elixir-ls`](https://marketplace.visualstudio.com/items?itemName=JakeBecker.elixir-ls) | Elixir | sim | sim | - |
| Haskell | [`haskell.haskell`](https://marketplace.visualstudio.com/items?itemName=haskell.haskell) | GHCup ² | sim | sim | - |
| R | [`REditorSupport.r`](https://marketplace.visualstudio.com/items?itemName=REditorSupport.r) | R, `languageserver` | sim | sim | - |
| Julia | [`julialang.language-julia`](https://marketplace.visualstudio.com/items?itemName=julialang.language-julia) | Julia | sim | sim | - |
| Perl | [`bscan.perlnavigator`](https://marketplace.visualstudio.com/items?itemName=bscan.perlnavigator) | Perl | sim | - | - |
| Vue | [`Vue.volar`](https://marketplace.visualstudio.com/items?itemName=Vue.volar) | - | sim | sim | - |
| Svelte | [`svelte.svelte-vscode`](https://marketplace.visualstudio.com/items?itemName=svelte.svelte-vscode) | - | sim | sim ³ | - |
| Terraform | [`hashicorp.terraform`](https://marketplace.visualstudio.com/items?itemName=hashicorp.terraform) | - | sim | sim | - |
| Shell script (Bash) | [`mads-hartmann.bash-ide-vscode`](https://marketplace.visualstudio.com/items?itemName=mads-hartmann.bash-ide-vscode) | - | sim | sim | - |
| Zig | [`ziglang.vscode-zig`](https://marketplace.visualstudio.com/items?itemName=ziglang.vscode-zig) | - | sim | sim | - |
| PowerShell | [`ms-vscode.PowerShell`](https://marketplace.visualstudio.com/items?itemName=ms-vscode.PowerShell) | PowerShell | sim | sim | - |

As marcas "sim" foram verificadas no GitHub, no Linux, com o VS Code e a extensão reais, dos dois lados da comparação, num projeto pequeno de cada linguagem. O traço em Implementação quer dizer que isso não se aplica ou não foi testado. O Perl Navigator não encontra referências.

1. No Intelephense, ir para a implementação é um recurso pago.
2. Se nunca usou a extensão neste computador, abra antes um projeto comum da linguagem e espere a instalação terminar. Na primeira vez ela instala o próprio servidor, e a revisão faria isso pelos dois lados ao mesmo tempo, o que falha em um deles.
3. Para achar usos de um arquivo TypeScript dentro de componentes, aceite quando a extensão oferecer ligar o plugin de TypeScript (`svelte.enable-ts-plugin`).

Mais detalhes:

- **C e C++:** o `clangd` também funciona para ir à definição. Sem um `compile_commands.json` no repositório, ele só acha referências em arquivos abertos.
- **C#:** a revisão esconde os arquivos `.sln` e `.slnx` da lista de arquivos do VS Code, para que os projetos dos dois lados sejam carregados. O C# Dev Kit não foi testado.
- **Kotlin:** a extensão antiga, `fwcd.kotlin`, não encontrou nada nos testes. Use a da JetBrains, que pede sua região e a preferência de envio de dados antes de começar.
- **Outras linguagens** podem funcionar, se a extensão delas aceitar duas cópias do projeto na mesma janela.

## Quando algo não funciona

| O que acontece | O que fazer |
|---|---|
| `F12` não acha nada em nenhum arquivo | Confira se a janela é confiável: **Workspaces: Manage Workspace Trust**. |
| `F12` não acha nada logo depois de abrir | A extensão da linguagem ainda está analisando o projeto. Veja o andamento na barra de status. Em projetos Java grandes, a primeira vez pode levar minutos. |
| Só uma linguagem não navega | Instale a extensão e a ferramenta da tabela acima. Depois, abra **View: Toggle Output** e escolha a extensão na lista para ver o erro. |
| Bibliotecas aparecem como não encontradas | Use **PR Reviewer: Install Dependencies...**. |
| A lista de PRs está vazia ou dá erro | Confira se a pasta aberta é um clone de um repositório do github.com e se a sua conta tem acesso a ele. Em organizações com SSO, autorize o VS Code na conta do GitHub. |
| O computador fica lento | A revisão abre duas cópias do projeto e usa cerca do dobro da memória. Feche outras janelas grandes. |

Os erros do PR Reviewer ficam em **View: Toggle Output**, na opção **PR Reviewer**.

## Publicar no Marketplace

### 1. Escolha um nome livre

Faça isso antes de tudo. O Marketplace exige que o nome da extensão e o nome de exibição sejam únicos, e **`pr-reviewer` já é usado por outra extensão**. Um nome publicado e removido não pode ser usado de novo, nem por você.

Procure em [marketplace.visualstudio.com](https://marketplace.visualstudio.com/vscode) se o nome está livre e troque aqui, por exemplo:

```sh
npm pkg set name="pr-side-by-side" displayName="PR Side by Side"
npm install --package-lock-only
```

Os testes acompanham a mudança. No README, troque à mão o nome no título, no comando de instalação e na pasta `andreassisrg.pr-reviewer` em "What is stored". Os textos dentro do VS Code, como "PR Reviewer: Submit Review...", vêm de `category` e `title` no `package.json` e podem ficar como estão.

O VS Code trata a extensão com o nome novo como outra. Desinstale a antiga e finalize antes as revisões abertas nela.

### 2. Crie o publisher

1. Entre em [marketplace.visualstudio.com/manage](https://marketplace.visualstudio.com/manage) com uma conta Microsoft.
2. Clique em **Create publisher**.
3. No campo **ID**, use `andreassisrg`, que é o valor de `publisher` no `package.json`. Se escolher outro, troque no `package.json` também. O ID não pode ser mudado depois.

### 3. Envie a primeira versão pelo site

Assim você não precisa criar nenhum token.

1. Confira o projeto, como em [Conferir uma mudança antes de publicar](#conferir-uma-mudança-antes-de-publicar).
2. Gere o pacote com `npm run package`.
3. Instale esse `.vsix` e faça uma revisão de verdade com ele.
4. Na página do publisher, escolha **New extension**, depois **Visual Studio Code**, e envie o `.vsix`.

O Marketplace verifica o pacote antes de mostrá-lo a todos. Depois disso, a extensão aparece na busca do VS Code. No README, troque a seção "Installing" e o aviso de que ela não está no Marketplace.

### 4. Publique as próximas versões

Aumente a versão, porque cada número só pode ser usado uma vez:

```sh
npm version patch   # 0.1.0 vira 0.1.1: correções
npm version minor   # 0.1.0 vira 0.2.0: novidades
git push --follow-tags
```

Depois gere o pacote e envie pelo site: na página do publisher, abra o menu **⋯** da extensão e escolha **Update**.

Se publicar com frequência, o GitHub pode fazer isso por você, sem guardar senha nem token:

1. Na página do publisher, abra **Trusted Publishing** e clique em **Create**. Informe o dono `andreassisrg`, o repositório `pr-reviewer` e o arquivo `publish.yml`.
2. Crie `.github/workflows/publish.yml`:

   ```yaml
   name: Publish
   on: workflow_dispatch
   permissions:
     contents: read
     id-token: write
   jobs:
     publish:
       runs-on: ubuntu-latest
       steps:
         - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
         - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
           with: { node-version: 24 }
         - run: npm ci
         - run: npm run lint
         - run: npm test
         - run: npm run package
         - run: npx vsce publish --oidc --packagePath *.vsix
   ```

3. Para publicar, abra a aba **Actions** no GitHub, escolha **Publish** e clique em **Run workflow**.

Este fluxo segue a documentação da Microsoft, mas ainda não foi usado neste projeto.

> Muitos tutoriais mandam criar um token (PAT) válido para todas as organizações do Azure DevOps. Evite: a Microsoft desativa esse tipo de token em 27 de janeiro de 2027.

### Se precisar voltar atrás

- **Uma versão saiu com defeito:** corrija e publique outra com número maior. É o caminho mais seguro.
- **Quer esconder a extensão:** use **Unpublish** no menu **⋯**.
- **Remove** apaga tudo e não pode ser desfeito. O nome fica bloqueado para sempre.

Fonte: [Publishing Extensions](https://code.visualstudio.com/api/working-with-extensions/publishing-extension), consultada em 26/12/2026.

## Conferir uma mudança antes de publicar

```sh
npm run lint
npm test
npm run test:integration
```

O último comando abre várias janelas do VS Code sozinho e leva cerca de um minuto. O GitHub repete os três no macOS, no Windows e no Linux a cada push na `main`.

A verificação **Languages** testa a navegação com a extensão real de cada linguagem. Ela roda no GitHub quando muda algo que pode afetá-la. Antes de publicar, rode também à mão, porque as extensões das linguagens mudam sem avisar: aba **Actions**, **Languages**, **Run workflow**.
