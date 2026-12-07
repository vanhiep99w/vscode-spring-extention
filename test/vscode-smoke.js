'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const vscode = require('vscode');

async function run() {
  const extension = vscode.extensions.getExtension('hieptran-local.spring-config-navigation');
  assert.ok(extension);
  assert.equal(extension.packageJSON.version, '0.2.3');
  await extension.activate();
  const [folder] = vscode.workspace.workspaceFolders;
  const open = (file) => vscode.workspace.openTextDocument(vscode.Uri.joinPath(folder.uri, file));
  const point = (doc, name) => {
    const index = doc.getText().indexOf(name);
    assert.notEqual(index, -1, name);
    return doc.positionAt(index + 1);
  };
  const exec = (name, doc, needle) => vscode.commands.executeCommand(name, doc.uri, point(doc, needle));
  const definitions = (doc, needle) => exec('vscode.executeDefinitionProvider', doc, needle);
  const implementations = (doc, needle) => exec('vscode.executeImplementationProvider', doc, needle);
  const actions = (doc, key) => {
    const pos = point(doc, key);
    return vscode.commands.executeCommand('vscode.executeCodeActionProvider', doc.uri, new vscode.Range(pos, pos));
  };
  const uriOf = (result) => result.targetUri ?? result.uri;
  const rangeOf = (result) => result.targetSelectionRange ?? result.range;

  for (const [service, app, config, line] of [
    ['orders', 'OrdersApplication', 'application-dev.yml', 1],
    ['inventory', 'InventoryApplication', 'application-dev.yml', 1],
    ['payments', 'PaymentsApplication', 'application-uat.properties', 0]
  ]) {
    const doc = await open(`${service}-service/src/main/java/example/${service}/${app}.java`);
    const results = await definitions(doc, 'workspace.region');
    assert.ok(results.some((result) => uriOf(result).fsPath === path.join(folder.uri.fsPath, 'config-repo', config) &&
      rangeOf(result).start.line === line), service);
  }

  const settings = await open('orders-service/src/main/java/example/orders/OrderNavigationSettings.java');
  assert.equal((await definitions(settings, '"demo.orders"')).length, 3);
  assert.equal((await definitions(settings, '"audit"')).length, 1);
  assert.equal((await definitions(settings, 'demo.orders.internal-route')).length, 0);
  const action = (await actions(settings, 'demo.orders.internal-route')).find((item) => item.title === 'Spring Boot: Find config declaration');
  assert.ok(action);
  // Execute the explicit lookup for the custom annotation; it has one result.
  await vscode.commands.executeCommand(action.command.command, ...action.command.arguments);
  assert.match(vscode.window.activeTextEditor.document.uri.fsPath, /orders-service-dev\.yml$/);

  const feign = await open('orders-service/examples/navigation/ShortcutNavigationFeignDemo.java');
  async function methodTargets(results) {
    const labels = [];
    for (const result of results) {
      const doc = await vscode.workspace.openTextDocument(uriOf(result));
      labels.push(doc.getText(rangeOf(result)));
    }
    return labels.sort();
  }
  // Simulate a Java extension that returns the Feign declaration itself.
  const selfDefinition = vscode.languages.registerDefinitionProvider({ language: 'java', scheme: 'file' }, {
    provideDefinition(doc, position) {
      if (doc !== feign) return;
      const word = doc.getWordRangeAtPosition(position);
      if (word && doc.getText(word) === 'readOne') return new vscode.Location(doc.uri, word);
    }
  });
  assert.deepEqual(await methodTargets(await definitions(feign, 'readOne')), ['readOne']);
  assert.deepEqual(await methodTargets(await implementations(feign, 'readOne')), ['readStatus']);
  assert.deepEqual(await methodTargets(await implementations(feign, 'writeOne')), ['writeStatus']);
  assert.deepEqual(await methodTargets(await implementations(feign, 'chooseVersion')), ['previewV1', 'previewV2']);
  assert.equal((await implementations(feign, 'missingConfig')).length, 0);
  assert.equal((await implementations(feign, 'noController')).length, 0);
  assert.equal((await implementations(feign, 'needsConfirmation')).length, 0);
  assert.ok((await actions(feign, 'needsConfirmation')).some((item) => item.title === 'Spring Boot: Go to API implementation'));
  const apiAction = (await actions(feign, 'writeOne')).find((item) => item.title === 'Spring Boot: Go to API implementation');
  await vscode.commands.executeCommand(apiAction.command.command, ...apiAction.command.arguments);
  assert.equal(vscode.window.activeTextEditor.document.getText(vscode.window.activeTextEditor.selection), 'writeStatus');

  const feignLinks = (await vscode.commands.executeCommand('vscode.executeLinkProvider', feign.uri)).filter(
    ({ target }) => target?.scheme === 'command' && target.path === 'springConfigNavigation.followFeignLink'
  );
  assert.deepEqual(feignLinks.map(({ range }) => feign.getText(range)), [
    'readOne', 'writeOne', 'chooseVersion', 'missingConfig', 'noController', 'needsConfirmation'
  ]);
  async function followEditorLink(method, expected, pick = false) {
    const clickPosition = point(feign, method);
    await vscode.window.showTextDocument(feign, { selection: new vscode.Range(clickPosition, clickPosition) });
    // Open through the same editor link handler as modifier-click. Accept
    // Quick Pick only for the unconfirmed target to assert direct navigation.
    for (let attempt = 0; attempt < 25; attempt++) {
      if (attempt % 5 === 0 && vscode.window.activeTextEditor?.document === feign) {
        await vscode.commands.executeCommand('editor.action.openLink');
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (pick) await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
      const editor = vscode.window.activeTextEditor;
      if (editor?.document.getText(editor.selection) === expected) return;
    }
    assert.fail(`Editor link for ${method} did not open ${expected}`);
  }
  try {
    await followEditorLink('readOne', 'readStatus');
    await followEditorLink('needsConfirmation', 'readStatus', true);
  } finally {
    selfDefinition.dispose();
  }
  console.log('Spring config and Feign VS Code smoke test passed.');
}

module.exports = { run };
