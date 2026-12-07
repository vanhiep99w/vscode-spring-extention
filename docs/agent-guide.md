# Contributor and agent navigation guide

| Task | Start here |
| --- | --- |
| Provider, Code Action, Quick Pick, active buffer or VS Code command | `extension.js`, `package.json` |
| Config files, profiles, imports, path boundaries | `core/config-repo.mjs` |
| Java annotation references and Feign/controller source ranges | `core/java-config-references.mjs` |
| Route variants, gateway rewrite, target verification | `core/api-navigation.mjs` |
| Regressions and on-editor contract | `test/navigation.test.js`, `test/vscode-smoke.js` |

Use the [architecture notes](architecture.md) for boundaries and
[the quickstart](../README.md) for demo steps. Unit tests create their own
small workspaces in the OS temporary directory. The optional editor smoke test
uses the separate `spring-test` demo workspace if you already have it. Its
`orders-service/examples/navigation` files do not need to compile with Maven.

## Verification

Run `npm test` from the extension directory. If you have the local
`spring-test` demo, set `SPRING_NAV_DEMO` to its absolute path and optionally
run the editor smoke test with an isolated VS Code profile:

```sh
ext="$PWD"
root="${SPRING_NAV_DEMO:?Set SPRING_NAV_DEMO to your local spring-test workspace}"
tmp="$(mktemp -d)"
code --user-data-dir "$tmp/user" --extensions-dir "$tmp/extensions" \
  --extensionDevelopmentPath="$ext" --extensionTestsPath="$ext/test/vscode-smoke.js" \
  --disable-workspace-trust --skip-welcome --skip-release-notes "$root"
```

If the VS Code launcher detaches, check the temporary profile's `user/logs`
for `Spring config and Feign VS Code smoke test passed.` The test checks actual
definition/implementation providers and both Code Actions. To verify packaging,
install the VSIX locally as shown in the quickstart.
