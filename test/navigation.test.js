'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');
const load = Promise.all([
  import('../core/config-repo.mjs'), import('../core/java-config-references.mjs'), import('../core/api-navigation.mjs')
]);
const read = (file, directory) => ({ text: fs.readFileSync(path.join(directory, file), 'utf8') });
const uri = (file, directory) => pathToFileURL(path.join(directory, file)).href;
const point = (source, needle, delta = 1) => {
  const offset = source.text.indexOf(needle);
  assert.notEqual(offset, -1, needle);
  const lines = source.text.slice(0, offset + delta).split(/\r?\n/);
  const at = { line: lines.length - 1, character: lines.at(-1).length };
  return { start: at, end: at };
};
function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spring-navigation-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, put(file, text) {
    const absolute = path.join(root, file);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, text);
    return uri(file, root);
  } };
}

test('recognizes Spring annotation fields, multiple placeholders and literal config references', async () => {
  const [, java] = await load;
  const source = { text: [
    'import org.springframework.beans.factory.annotation.Value;',
    'import org.springframework.boot.context.properties.ConfigurationProperties;',
    'import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;',
    'import org.springframework.scheduling.annotation.Scheduled;',
    'import org.springframework.context.annotation.PropertySource;',
    'import org.springframework.cloud.openfeign.FeignClient;',
    'import org.springframework.web.bind.annotation.GetMapping;',
    'import org.springframework.kafka.annotation.KafkaListener;',
    'import org.springframework.amqp.rabbit.annotation.RabbitListener;',
    'import org.springframework.jms.annotation.JmsListener;',
    '@DemoRoute("${demo.orders.internal-route}")',
    '@PropertySource("classpath:${demo.property-source.file:navigation-defaults}.properties")',
    'class Demo {',
    '  @ConfigurationProperties(prefix = "demo.orders") record Options(String label) {}',
    '  @ConditionalOnProperty(prefix = "demo.features", name = {"orders", "audit"})',
    '  void banner(@Value("${demo.orders.label:local} (${workspace.region:local})") String label) {}',
    '  @Scheduled(zone = "${demo.jobs.cleanup.zone:UTC}") void cleanup() {}',
    '  @KafkaListener(topics = {"${demo.messaging.kafka.orders-topic}", "${demo.messaging.kafka.payments-topic}"})',
    '  void onKafka() {}',
    '  @RabbitListener(queues = "${demo.messaging.rabbit.queue}") void onRabbit() {}',
    '  @JmsListener(destination = "${demo.messaging.jms.destination}") void onJms() {}',
    '}',
    '@FeignClient(name = "payments", url = "${clients.payments.base-url:http://localhost:8082}")',
    'interface Api { @GetMapping("${shortcut-demo.version}/{id}") String find(); }',
  ].join('\n') };
  for (const [needle, expected] of [
    ['workspace.region', { keys: ['workspace.region'] }],
    ['demo.orders.label', { keys: ['demo.orders.label'] }],
    ['"demo.orders"', { prefix: 'demo.orders' }],
    ['"audit"', { keys: ['demo.features.audit'] }],
    ['"demo.features"', { keys: ['demo.features.orders', 'demo.features.audit'] }],
    ['demo.jobs.cleanup.zone', { keys: ['demo.jobs.cleanup.zone'] }],
    ['demo.property-source.file', { keys: ['demo.property-source.file'] }],
    ['demo.messaging.kafka.payments-topic', { keys: ['demo.messaging.kafka.payments-topic'] }],
    ['demo.messaging.rabbit.queue', { keys: ['demo.messaging.rabbit.queue'] }],
    ['demo.messaging.jms.destination', { keys: ['demo.messaging.jms.destination'] }],
    ['clients.payments.base-url', { keys: ['clients.payments.base-url'] }],
    ['shortcut-demo.version', { keys: ['shortcut-demo.version'] }],
  ]) {
    assert.deepEqual(java.configReferenceAt(source, point(source, needle))?.query, expected, needle);
  }
  const custom = point(source, 'demo.orders.internal-route');
  assert.equal(java.configReferenceAt(source, custom), undefined);
  assert.deepEqual(java.configReferenceAt(source, custom, { explicit: true })?.query, { keys: ['demo.orders.internal-route'] });
  assert.equal(java.configReferenceAt(source, point(source, '{id}')), undefined);
  assert.equal(java.configReferenceAt(source, point(source, 'http://localhost')), undefined);
});

test('resolves workspace.region for each service, including nested YAML and properties', async (t) => {
  const [config] = await load;
  const { root, put } = workspace(t);
  put('config-repo/application-dev.yml', 'workspace:\n  region: local-dev\n');
  put('config-repo/application-uat.properties', 'workspace.region=local-uat\n');
  for (const [service, extension, profile, target, line] of [
    ['orders', 'properties', 'dev', 'application-dev.yml', 1],
    ['inventory', 'yml', 'dev', 'application-dev.yml', 1],
    ['payments', 'yaml', 'uat', 'application-uat.properties', 0],
  ]) {
    const contents = extension === 'properties' ? `spring.application.name=${service}\nspring.profiles.active=${profile}\n` :
      `spring:\n  application:\n    name: ${service}\n  profiles:\n    active: ${profile}\n`;
    put(`${service}/src/main/resources/application.${extension}`, contents);
    const source = put(`${service}/src/main/java/App.java`, 'class App {}');
    const lookup = config.resolveConfigLookup(root, 'config-repo', source);
    assert.deepEqual(lookup.profiles, [profile]);
    assert.deepEqual(config.findConfigDeclarations(lookup, lookup.profiles, 'workspace.region')
      .map(({ relativePath, range }) => [relativePath, range.start.line]), [[target, line]]);
  }
});

test('supports search paths, local imports, profile groups and workspace boundaries', async (t) => {
  const [config] = await load;
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'spring-config-vscode-fixture-'));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  const put = (file, text) => {
    const absolute = path.join(fixture, file);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, text);
  };
  put('orders/src/main/java/Orders.java', 'class Orders {}');
  put('orders/src/main/resources/application.properties', [
    'spring.application.name=orders', 'spring.profiles.active=prod',
    'spring.profiles.group.prod[0]=blue', 'spring.config.import=extra.yml'
  ].join('\n'));
  put('orders/src/main/resources/extra.yml', 'app:\n  servers:\n    - host: local\n');
  put('config-repo/blue/orders/application.yml', 'app:\n  mode: blue\n');
  put('config-repo/green/orders/application.yml', 'app:\n  mode: green\n');
  const source = uri('orders/src/main/java/Orders.java', fixture);
  const lookup = config.resolveConfigLookup(fixture, 'config-repo', source, ['{profile}/{application}']);
  assert.deepEqual(lookup.profiles, ['prod', 'blue']);
  assert.deepEqual(config.findConfigDeclarations(lookup, lookup.profiles, { prefix: 'app' })
    .map(({ relativePath }) => relativePath).sort(), ['./orders/src/main/resources/extra.yml', 'blue/orders/application.yml']);
  assert.equal(config.findConfigDeclarations(lookup, lookup.profiles, 'app.servers[0].host').length, 1);
  assert.throws(() => config.resolveConfigLookup(fixture, '../', source), config.ConfigLookupError);
  fs.symlinkSync(path.join(fixture, 'config-repo'), path.join(fixture, 'linked-repo'), 'dir');
  assert.throws(() => config.resolveConfigLookup(fixture, 'linked-repo', source), config.ConfigLookupError);
});

test('Feign matches verbs and all proven variants, and leaves unverified URLs for the picker', async (t) => {
  const [config, java, api] = await load;
  const { root, put } = workspace(t);
  put('caller/src/main/resources/application.properties', 'spring.application.name=caller\nspring.profiles.active=dev\n');
  put('payments/src/main/resources/application.properties', 'spring.application.name=payments\nserver.port=8082\n');
  put('config-repo/caller.properties', 'shortcut.status-path=/status\nshortcut.version=v1\n');
  put('config-repo/caller-dev.properties', 'shortcut.status-path=/status\nshortcut.version=v2\n');
  const source = { text: [
    'import org.springframework.cloud.openfeign.FeignClient;',
    'import org.springframework.web.bind.annotation.*;',
    '@FeignClient(name="payments", url="http://localhost:8082", path="/internal")',
    'interface Client {',
    ' @GetMapping("${shortcut.status-path}/{id}") String readOne();',
    ' @PostMapping("${shortcut.status-path}/{id}") String writeOne();',
    ' @GetMapping("${shortcut.version}/preview/{id}") String chooseVersion();',
    ' @GetMapping("${shortcut.missing}/{id}") String missingConfig();',
    ' @GetMapping("/not-indexed/{id}") String noController();',
    '}',
    '@FeignClient(name="alias", url="http://payments-alias.example.test:8082", path="/internal")',
    'interface Alias { @GetMapping("/status/{id}") String needsConfirmation(); }',
  ].join('\n') };
  const caller = put('caller/src/main/java/Client.java', source.text);
  const controller = { text: [
    'import org.springframework.web.bind.annotation.*;',
    '@RestController @RequestMapping("/internal") class Routes {',
    ' @GetMapping("/status/{paymentId}") String readStatus() { return ""; }',
    ' @PostMapping("/status/{paymentId}") String writeStatus() { return ""; }',
    ' @GetMapping("/v1/preview/{paymentId}") String previewV1() { return ""; }',
    ' @GetMapping("/v2/preview/{paymentId}") String previewV2() { return ""; }',
    '}',
  ].join('\n') };
  const receiver = put('payments/src/main/java/Routes.java', controller.text);
  const evaluate = (needle, gateway) => {
    const method = java.feignMethodAt(source, point(source, needle), { nameOnly: true });
    assert.ok(method, needle);
    const variants = api.resolveFeignRoutes(caller, method, root, 'config-repo', undefined, gateway);
    const symbols = java.controllerSymbols(receiver, controller, method.verb);
    return api.findApiImplementations(symbols, variants, { worktree: root, repo: 'config-repo', verb: method.verb, sourceAt: () => undefined });
  };
  for (const [name, targets] of [
    ['readOne', ['readStatus']], ['writeOne', ['writeStatus']], ['chooseVersion', ['previewV1', 'previewV2']]
  ]) {
    const result = evaluate(name);
    assert.equal(result.incomplete, false);
    assert.deepEqual(result.targets.map(({ label }) => label.split('.').at(-1)).sort(), targets);
  }
  assert.throws(() => evaluate('missingConfig'), config.ConfigLookupError);
  assert.deepEqual(evaluate('noController').targets, []);
  const unconfirmed = evaluate('needsConfirmation');
  assert.equal(unconfirmed.incomplete, true);
  assert.deepEqual(unconfirmed.targets.map(({ label }) => label), ['Routes.readStatus']);
  const rule = { origin: 'http://payments-alias.example.test:8082', externalPrefix: '/internal',
    service: 'payments', internalPrefix: '/internal' };
  assert.equal(evaluate('needsConfirmation', [rule]).incomplete, false);
  assert.throws(() => evaluate('needsConfirmation', [rule, rule]), config.ConfigLookupError);
  assert.deepEqual(evaluate('needsConfirmation', [{ ...rule, service: 'inventory' }]).targets, []);
});

test('gateway rewrite selects the stated service and includes the controller context path', async (t) => {
  const [, java, api] = await load;
  const worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'spring-config-gateway-'));
  t.after(() => fs.rmSync(worktree, { recursive: true, force: true }));
  const put = (file, text) => {
    const absolute = path.join(worktree, file);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, text);
  };
  const caller = 'caller/src/main/java/Client.java';
  put('caller/src/main/resources/application.properties', 'spring.application.name=caller\n');
  put(caller, 'import org.springframework.cloud.openfeign.FeignClient;\n' +
    'import org.springframework.web.bind.annotation.GetMapping;\n' +
    '@FeignClient(name="alias", url="https://gateway.example.test", path="/edge/payments")\n' +
    'interface Client { @GetMapping("/status/{id}") String fetch(); }\n');
  const controller = 'import org.springframework.web.bind.annotation.*;\n' +
    '@RestController class Routes { @GetMapping("/status/{number}") String status() { return "ok"; } }\n';
  const source = read(caller, worktree);
  const method = java.feignMethodAt(source, point(source, 'fetch'), { nameOnly: true });
  const gateway = [{ origin: 'https://gateway.example.test', externalPrefix: '/edge/payments',
    service: 'payments', internalPrefix: '/app' }];
  const search = api.resolveFeignRoutes(uri(caller, worktree), method, worktree, undefined, undefined, gateway);
  const symbols = ['payments', 'other'].flatMap((service) => {
    put(service + '/src/main/resources/application.properties', `spring.application.name=${service}\nserver.servlet.context-path=/app\n`);
    const file = service + '/src/main/java/Routes.java';
    put(file, controller);
    return java.controllerSymbols(uri(file, worktree), read(file, worktree), 'GET');
  });
  const result = api.findApiImplementations(symbols, search, { worktree, verb: 'GET', sourceAt: () => undefined });
  assert.equal(result.incomplete, false);
  assert.deepEqual(result.targets.map(({ service, label }) => [service, label]), [['payments', 'Routes.status']]);
});
