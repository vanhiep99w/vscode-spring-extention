'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const vscode = require('vscode');

const FIND_CONFIG = 'springConfigNavigation.findDeclaration';
const GO_TO_API = 'springConfigNavigation.goToApiImplementation';
const FOLLOW_FEIGN = 'springConfigNavigation.followFeignLink';
const FIND_TITLE = 'Spring Boot: Find config declaration';
const API_TITLE = 'Spring Boot: Go to API implementation';
const MAX_LOCAL_FILES = 256;
const MAX_LOCAL_UNITS = 4 * 1024 * 1024;
const selector = { language: 'java', scheme: 'file' };

function asRange({ start, end }) {
  return new vscode.Range(start.line, start.character, end.line, end.character);
}

function links(targets, origin) {
  return targets.map(({ uri, range }) => {
    const targetRange = asRange(range);
    return { originSelectionRange: asRange(origin), targetUri: vscode.Uri.parse(uri), targetRange, targetSelectionRange: targetRange };
  });
}

function rangeAt(position) {
  return new vscode.Range(position, position);
}

function fileLabel({ relativePath, range }) {
  return `${relativePath}:${range.start.line + 1}:${range.start.character + 1}`;
}

function sameLocation(left, right) {
  return left.uri === right.uri && left.range.start.line === right.range.start.line &&
    left.range.start.character === right.range.start.character;
}

async function openTarget({ uri, range }) {
  const selection = asRange(range);
  await vscode.window.showTextDocument(vscode.Uri.parse(uri), { selection });
}

async function activate(context) {
  const [config, java, api] = await Promise.all([
    import('./core/config-repo.mjs'), import('./core/java-config-references.mjs'), import('./core/api-navigation.mjs')
  ]);
  const snapshots = new WeakMap();

  function snapshot(document) {
    const cached = snapshots.get(document);
    if (cached?.version === document.version) return cached;
    const lastLine = document.lineCount - 1;
    if (document.offsetAt(document.lineAt(lastLine).range.end) > 512 * 1024) return;
    const value = { version: document.version, text: document.getText() };
    snapshots.set(document, value);
    return value;
  }

  function settings(document) {
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    if (!folder) return;
    const root = folder.uri.fsPath;
    const realRoot = fs.realpathSync(root);
    const options = vscode.workspace.getConfiguration('springConfigNavigation', document.uri);
    const repo = options.get('configRepo', 'config-repo');
    return { folder, root, realRoot, repo, searchPaths: options.get('configSearchPaths'), gateway: options.get('apiGatewayRoutes') };
  }

  function fileUri(options, uri) {
    const relative = path.relative(options.root, uri.fsPath);
    return pathToFileURL(path.resolve(options.realRoot, relative)).href;
  }

  function configLookup(document, options) {
    return config.resolveConfigLookup(options.realRoot, options.repo, fileUri(options, document.uri), options.searchPaths);
  }

  function liveSources(options) {
    return new Map(vscode.workspace.textDocuments.filter((doc) => doc.uri.scheme === 'file' && doc.languageId === 'java' &&
      vscode.workspace.getWorkspaceFolder(doc.uri)?.uri.toString() === options.folder.uri.toString())
      .map((doc) => [fileUri(options, doc.uri), snapshot(doc)]).filter(([, source]) => source));
  }

  async function indexedSymbols(options) {
    const entries = await vscode.commands.executeCommand('vscode.executeWorkspaceSymbolProvider', '@/');
    if (!Array.isArray(entries)) return [];
    return entries.filter(({ name, location }) => name.startsWith('@/') && location?.range && location.uri.scheme === 'file' &&
      vscode.workspace.getWorkspaceFolder(location.uri)?.uri.toString() === options.folder.uri.toString())
      .map(({ name, location }) => ({ name, location: { uri: fileUri(options, location.uri), range: location.range } }));
  }

  async function controllerIndex(options, verb, live, token) {
    const candidates = await vscode.workspace.findFiles(
      new vscode.RelativePattern(options.folder, '**/src/main/java/**/*.java'),
      '**/{.git,node_modules,target,build,out}/**', MAX_LOCAL_FILES + 1, token
    );
    if (token?.isCancellationRequested) return [];
    if (candidates.length > MAX_LOCAL_FILES) return indexedSymbols(options);

    const symbols = [];
    let units = 0;
    for (const candidate of candidates) {
      const uri = fileUri(options, candidate);
      const saved = config.readWorktreeJava(options.realRoot, uri);
      if (!saved) continue;
      const source = live.get(uri) ?? saved;
      if ((units += source.text.length) > MAX_LOCAL_UNITS) return indexedSymbols(options);
      if (source.text.includes('Controller')) symbols.push(...java.controllerSymbols(uri, source, verb));
    }
    return symbols;
  }

  async function apiLookup(document, options, method, token) {
    const repo = options.repo === 'config-repo' && !fs.existsSync(path.join(options.realRoot, 'config-repo'))
      ? undefined : options.repo || undefined;
    const search = api.resolveFeignRoutes(fileUri(options, document.uri), method,
      options.realRoot, repo, options.searchPaths, options.gateway);
    const live = liveSources(options);
    const symbols = await controllerIndex(options, method.verb, live, token);
    if (token?.isCancellationRequested) return;
    return api.findApiImplementations(symbols, search, {
      worktree: options.realRoot, repo, searchPaths: options.searchPaths, verb: method.verb, sourceAt: (uri) => live.get(uri)
    });
  }

  async function nativeLookup(document, position, token, implementation = false) {
    const source = snapshot(document);
    if (!source || token.isCancellationRequested) return;
    const cursor = rangeAt(position);
    const reference = implementation ? undefined : java.configReferenceAt(source, cursor);
    // Feign method clicks use a DocumentLink. Returning the controller as a
    // Definition as well mixes it with Java's definition of the Feign method.
    const method = implementation ? java.feignMethodAt(source, cursor) : undefined;
    if (!reference && !method) return;
    // Modifier-hover also requests definitions. Do not prompt or override unrelated Java navigation.
    try {
      const options = settings(document);
      if (!options) return;
      if (reference) {
        const lookup = configLookup(document, options);
        const targets = config.findConfigDeclarations(lookup, lookup.profiles, reference.query, 64);
        if (!token.isCancellationRequested && targets.length && targets.length <= 64) return links(targets, reference.range);
        return;
      }
      const result = await apiLookup(document, options, method, token);
      if (!result || result.incomplete || !result.targets.length || token.isCancellationRequested || document.version !== source.version) return;
      return result.targets.map(({ uri, range }) => new vscode.Location(vscode.Uri.parse(uri), asRange(range)));
    } catch {
      return undefined;
    }
  }

  async function runAction(command, args, { methodNameOnly = false } = {}) {
    try {
      const editor = vscode.window.activeTextEditor;
      if (!args && (!editor || editor.document.languageId !== 'java')) {
        throw new config.ConfigLookupError('Open a Java file and put the cursor on a Spring config key or Feign method.');
      }
      const document = args ? await vscode.workspace.openTextDocument(args.uri) : editor.document;
      const range = args?.range ?? editor.selection;
      const source = snapshot(document);
      if (!source || (args && args.version !== source.version)) {
        throw new config.ConfigLookupError('The Java declaration changed. Run the action again.');
      }
      const options = settings(document);
      if (!options) throw new config.ConfigLookupError('Open the common workspace folder that contains your services.');
      const stillCurrent = () => !document.isClosed && document.version === source.version;

      if (command === FIND_CONFIG) {
        const reference = java.configReferenceAt(source, range, { explicit: true });
        if (!reference) throw new config.ConfigLookupError('Put the cursor on a config key inside a Java annotation.');
        const lookup = configLookup(document, options);
        let profiles = lookup.profiles;
        if (!profiles.length) {
          const choices = config.listConfigProfiles(lookup).map((profile) => ({ label: `Profile: ${profile}`, profile }));
          if (choices.length) {
            const picked = await vscode.window.showQuickPick([...choices, { label: 'Base files only' }], {
              placeHolder: 'Select a local config profile'
            });
            if (!picked || !stillCurrent()) return;
            if (picked.profile) profiles = config.expandConfigProfiles(lookup, [picked.profile]);
          }
        }
        const matches = config.findConfigDeclarations(lookup, profiles, reference.query, 256);
        if (matches.length > 256) throw new config.ConfigLookupError('Too many declarations; narrow the property or search paths.');
        if (!matches.length) throw new config.ConfigLookupError('No matching declaration in the selected local config files.');
        const picked = matches.length === 1 ? { target: matches[0] } : await vscode.window.showQuickPick(
          matches.map((target) => ({ label: fileLabel(target), target })), { placeHolder: 'Select a local config declaration' }
        );
        if (!picked || !stillCurrent()) return;
        if (matches.length > 1) {
          const fresh = configLookup(document, settings(document));
          const next = config.findConfigDeclarations(fresh, fresh.profiles.length ? fresh.profiles : profiles, reference.query, 256);
          if (!next.some((target) => sameLocation(target, picked.target))) {
            throw new config.ConfigLookupError('The selected declaration changed. Run the lookup again.');
          }
        }
        await openTarget(picked.target);
        return;
      }

      const method = java.feignMethodAt(source, range, { nameOnly: methodNameOnly });
      if (!method) throw new config.ConfigLookupError('Put the cursor on a supported Feign method or its mapping.');
      const result = await apiLookup(document, options, method);
      if (!stillCurrent()) return;
      if (!result.targets.length) throw new config.ConfigLookupError('No local controller matches this Feign route. Check the route config or use API symbol search.');
      const picked = result.targets.length === 1 && !result.incomplete ? { target: result.targets[0] } :
        await vscode.window.showQuickPick(result.targets.map((target) => ({
          label: `${method.verb} ${[...target.routes.values()].join(', ')} — ${target.label}`,
          description: [target.service, fileLabel(target)].filter(Boolean).join(' • '),
          detail: [target.conditioned && 'Mapping conditions are not verified', ...target.files].filter(Boolean).join(' • '), target
        })), { placeHolder: result.incomplete ? 'Target not fully confirmed: select a local controller' : 'Select a local controller' });
      if (!picked || !stillCurrent()) return;
      if (result.targets.length > 1 || result.incomplete) {
        const current = await apiLookup(document, settings(document), method);
        if (!stillCurrent()) return;
        if (!current?.targets.some((target) => sameLocation(target, picked.target) &&
            target.label === picked.target.label && target.service === picked.target.service &&
            target.conditioned === picked.target.conditioned &&
            JSON.stringify([...target.routes]) === JSON.stringify([...picked.target.routes]))) {
          throw new config.ConfigLookupError('The selected API mapping changed. Run the lookup again.');
        }
      }
      await openTarget(picked.target);
    } catch (error) {
      const message = error instanceof config.ConfigLookupError ? error.message : 'Local Spring navigation could not complete.';
      void vscode.window.showInformationMessage(`Spring Boot: ${message}`);
    }
  }

  function feignDocumentLinks(document, token) {
    const source = snapshot(document);
    if (!source || token.isCancellationRequested || !vscode.workspace.getWorkspaceFolder(document.uri)) return;
    return java.feignMethodNameRanges(source).map((range) => {
      const point = { uri: document.uri.toString(), version: document.version, ...range.start };
      const target = vscode.Uri.parse(`command:${FOLLOW_FEIGN}?${encodeURIComponent(JSON.stringify([point]))}`);
      const link = new vscode.DocumentLink(asRange(range), target);
      link.tooltip = 'Go to Feign API implementation';
      return link;
    });
  }

  function followFeignLink(point) {
    if (!point || typeof point.uri !== 'string' || !Number.isSafeInteger(point.line) ||
        !Number.isSafeInteger(point.character) || point.line < 0 || point.character < 0) return;
    const document = vscode.workspace.textDocuments.find((doc) => doc.uri.scheme === 'file' && doc.languageId === 'java' &&
      doc.uri.toString() === point.uri && doc.version === point.version);
    if (!document || !vscode.workspace.getWorkspaceFolder(document.uri)) return;
    const position = new vscode.Position(point.line, point.character);
    if (!document.validatePosition(position).isEqual(position)) return;
    return runAction(GO_TO_API, { uri: document.uri, range: rangeAt(position), version: point.version }, { methodNameOnly: true });
  }

  context.subscriptions.push(
    vscode.languages.registerDefinitionProvider(selector, { provideDefinition: nativeLookup }),
    vscode.languages.registerImplementationProvider(selector, {
      provideImplementation: (document, position, token) => nativeLookup(document, position, token, true)
    }),
    vscode.languages.registerDocumentLinkProvider(selector, { provideDocumentLinks: feignDocumentLinks }),
    vscode.languages.registerCodeActionsProvider(selector, {
      provideCodeActions(document, range) {
        const source = snapshot(document);
        if (!source || !vscode.workspace.getWorkspaceFolder(document.uri)) return;
        const args = { uri: document.uri, range, version: source.version };
        return [
          java.configReferenceAt(source, range, { explicit: true }) && [FIND_TITLE, FIND_CONFIG],
          java.feignMethodAt(source, range) && [API_TITLE, GO_TO_API]
        ].filter(Boolean).map(([title, command]) => {
          const action = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
          action.command = { title, command, arguments: [args] };
          return action;
        });
      }
    }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
    vscode.commands.registerCommand(FIND_CONFIG, (args) => runAction(FIND_CONFIG, args)),
    vscode.commands.registerCommand(GO_TO_API, (args) => runAction(GO_TO_API, args)),
    vscode.commands.registerCommand(FOLLOW_FEIGN, followFeignLink)
  );
}

module.exports = { activate };
