'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');
const load = Promise.all([import('../core/java-config-references.mjs'), import('../core/api-navigation.mjs')]);

async function fixture(t) {
  const [java, api] = await load;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-spring-feign-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (file, text) => {
    const fullPath = path.join(root, file);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, text);
    return pathToFileURL(fullPath).href;
  };
  const properties = (service, contents) => put(`${service}/src/main/resources/application.properties`,
    `spring.application.name=${service}\n${contents}`);
  properties('caller', 'spring.profiles.active=dev\n');
  properties('payments', 'server.port=8081\n');
  properties('actual', 'server.port=8082\n');

  function client(attributes, mapping = '@GetMapping("/status")') {
    const text = 'import org.springframework.cloud.openfeign.FeignClient;\n' +
      'import org.springframework.web.bind.annotation.*;\n' +
      `@FeignClient(name="payments"${attributes ? `, ${attributes}` : ''})\n` +
      `interface Client { ${mapping} String fetch(); }`;
    const uri = put('caller/src/main/java/Client.java', text);
    const source = { text };
    const [range] = java.feignMethodNameRanges(source);
    assert.ok(range, 'Feign method must be recognized');
    const method = java.feignMethodAt(source, range, { nameOnly: true });
    assert.ok(method);
    return { uri, method };
  }

  function controller(service, name, methods, classMapping = '') {
    const text = `import org.springframework.web.bind.annotation.*;\n@RestController ${classMapping}\nclass ${name} {${methods}}`;
    const uri = put(`${service}/src/main/java/${name}.java`, text);
    return java.controllerSymbols(uri, { text }, 'GET');
  }

  function find({ uri, method }, symbols) {
    const search = api.resolveFeignRoutes(uri, method, root);
    return api.findApiImplementations(symbols, search, { worktree: root, verb: method.verb, sourceAt: () => undefined });
  }
  return { put, client, controller, find };
}

const method = (mapping) => `${mapping} String status(){return "";}`;
const plain = method('@GetMapping("/status")');

// Core regressions use temporary modules so the demo's profiles can be edited independently.
test('uses local Feign URL from the active profile, but annotation URL wins', async (t) => {
  const f = await fixture(t);
  f.put('caller/src/main/resources/application-dev.yml', `spring:
  cloud:
    openfeign:
      client:
        config:
          payments:
            url: http://localhost:8082
          billing-read:
            url: http://localhost:8081
          environment-only:
            url: "\${PAYMENTS_URL}"
feign:
  read-id: billing-read
`);
  f.put('caller/src/main/resources/application-uat.properties',
    'spring.cloud.openfeign.client.config.payments.url=http://localhost:8081\n');
  const symbols = [...f.controller('payments', 'Payments', plain), ...f.controller('actual', 'Actual', plain)];
  for (const [attributes, expected, usesConfig] of [
    ['', 'actual', true],
    ['contextId="${feign.read-id}"', 'payments', true],
    ['url="${feign.undefined-url:}"', 'actual', true],
    ['contextId="environment-only", url="http://localhost:8081"', 'payments', false],
    ['url="http://localhost:8081"', 'payments', false],
  ]) {
    const result = f.find(f.client(attributes), symbols);
    assert.equal(result.incomplete, false, attributes);
    assert.deepEqual(result.targets.map(({ service }) => service), [expected], attributes);
    if (usesConfig) assert.ok([...result.targets[0].files].some((file) => file.endsWith('/application-dev.yml')));
  }
  assert.throws(() => f.find(f.client('contextId="environment-only"'), symbols), /configured Feign URL is not literal/);
});

test('keeps configured URL and path variants correlated by their local config sources', async (t) => {
  const f = await fixture(t);
  f.put('caller/src/main/resources/application.yml', `spring:
  cloud:
    openfeign:
      client:
        config:
          payments:
            url: http://localhost:8081
route: /before
`);
  f.put('caller/src/main/resources/application-dev.properties',
    'spring.cloud.openfeign.client.config.payments.url=http://localhost:8082\nroute=/after\n');
  const both = method('@GetMapping("/before")') + '@GetMapping("/after") String after(){return "";}';
  const symbols = [...f.controller('payments', 'Payments', both), ...f.controller('actual', 'Actual', both)];
  const result = f.find(f.client('', '@GetMapping("${route}")'), symbols);
  assert.equal(result.incomplete, false);
  assert.deepEqual(result.targets.map(({ label }) => label).sort(), ['Actual.after', 'Payments.status']);
});

test('header, parameter and content-type mappings require choosing a controller', async (t) => {
  const f = await fixture(t);
  const client = f.client('');
  const generic = f.controller('payments', 'Generic', plain);
  for (const [mapping, classMapping] of [
    ['@GetMapping(path="/status", headers="X-Mode=other")', ''],
    ['@GetMapping(path="/status", params="tenant")', ''],
    ['@GetMapping(path="/status", produces="application/json")', ''],
    ['@GetMapping(path="/status", consumes="application/json")', ''],
    ['@GetMapping(path="/status", version="2")', ''],
    ['@GetMapping(path="/status")', '@RequestMapping(headers="X-Tenant=example")'],
  ]) {
    const candidate = f.controller('payments', 'Conditioned', method(mapping), classMapping);
    const only = f.find(client, candidate);
    assert.equal(only.incomplete, true, mapping + classMapping);
    assert.equal(only.targets[0].conditioned, true);
    const both = f.find(client, [...generic, ...candidate]);
    assert.equal(both.incomplete, true);
    assert.deepEqual(both.targets.map(({ label, conditioned }) => [label, conditioned]),
      [['Generic.status', false], ['Conditioned.status', true]]);
  }
  const conditionedClient = f.find(f.client('', '@GetMapping(path="/status", produces="application/json")'), generic);
  assert.equal(conditionedClient.incomplete, true);
  assert.equal(conditionedClient.targets[0].conditioned, true);
});

test('filters unrelated local routes before lookup limits, without dropping possible dynamic candidates', async (t) => {
  const f = await fixture(t);
  const client = f.client('');
  const known = f.controller('payments', 'Known', plain);
  const unrelated = f.controller('payments', 'Health', method('@GetMapping("/health/${not.declared}")'));
  const many = Array.from({ length: 129 }, (_, index) => f.controller('payments', `Other${index}`,
    method(`@GetMapping("/other${index}")`))).flat();
  const filtered = f.find(client, [...many, ...unrelated, ...known]);
  assert.equal(filtered.incomplete, false);
  assert.deepEqual(filtered.targets.map(({ label }) => label), ['Known.status']);

  const unknown = f.controller('payments', 'Unknown', method('@GetMapping("${not.declared}")'));
  assert.equal(f.find(client, [...unknown, ...known]).incomplete, true);

  f.put('payments/src/main/resources/application.yml', 'server:\n  servlet:\n    context-path: /app\nroute: v2/lookup\n');
  const contextual = f.controller('payments', 'Dynamic', method('@GetMapping("/${route}/{number}")'), '@RequestMapping("/payments")');
  const dynamic = f.find(f.client('', '@GetMapping("/app/payments/v2/lookup/{id}")'), contextual);
  assert.equal(dynamic.incomplete, false);
  assert.deepEqual(dynamic.targets.map(({ label }) => label), ['Dynamic.status']);
});
