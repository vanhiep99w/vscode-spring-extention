# VS Code navigation architecture

## Native and explicit actions

`extension.js` registers VS Code definition, implementation, document-link,
and code-action providers on local Java documents. A definition request may be
a modifier hover: it does not prompt or take over unrelated Java navigation.
An explicit modifier click on a Feign method follows its editor link. The link
command opens one confirmed controller or shows a controller-only picker. The
extension does not publish Feign destinations through the definition provider:
VS Code would merge them with Java providers' results, including the Feign
method's own declaration. Go to Implementation still reports confirmed targets.
The explicit commands may show config profile/file choices and diagnostics.
Use a source version guard and revalidate a destination after a picker.

## Local config

The annotation parser recognizes imported Spring annotations or qualified names.
It recognizes literal placeholders in `@Value`, Feign and mapping annotations,
`@Scheduled`, `@PropertySource`, Kafka, Rabbit and JMS listeners. It also
supports literal `@ConfigurationProperties` prefixes and
`@ConditionalOnProperty` names. A custom annotation with a direct placeholder
requires the explicit config command. This is source recognition, not Java
symbol binding or SpEL evaluation.

The config reader uses the source service's saved application metadata. It
reads .properties, .yml and .yaml, profile variants, includes/groups, and local
profile activation expressions. It follows supported relative
`spring.config.import` files within the service or config checkout. Workspace
boundaries and symlinks are validated. It neither contacts a config server nor
computes runtime precedence.

## Feign routes

Resolve the client and controller templates independently from their local
service config, then compare the HTTP verb and path. Match simple path variables
by shape, not by variable name. Explicit gateway rules can confirm the service
and rewrite the path; context paths are added on the controller side. Service
name (when no URL is set) or compatible loopback/port evidence can confirm
direct matches. When annotation `url` is empty, read the literal
`spring.cloud.openfeign.client.config.<contextId>.url`, defaulting the context
ID to the client name. Annotation URLs take precedence. Other URL candidates
and routes whose headers, parameters, media types, or API version have not
been verified require explicit selection. Conflicting values are grouped by
config document; there is no guessed Cartesian product or runtime winner.

In small workspaces the adapter indexes local controller sources in conventional
`src/main/java` trees with bounded reads, using open Java buffers where available.
Larger workspaces fall back to Spring Tools' public workspace-symbol search
(`@/`), still validating actual controller source. Lookup is scoped to the
caller's VS Code workspace folder. Generic method-level `@RequestMapping`,
inherited, composed or dynamic Java routes, and runtime routing/conditions
are not evaluated.

## Provenance

The three modules in `core/` are adapted from
[`22dafcbe77d2316d423b40dc24d1546046f1f16f`](https://github.com/vanhiep99w/zed-spring-tools/commit/22dafcbe77d2316d423b40dc24d1546046f1f16f)
under Apache-2.0. The VS Code port adds the local symbol adapter and changes
editor-specific messages. It does not bundle the Zed runtime, language servers
or the Zed coordinator process. This project wiki and guide follow the intent
of the separate [Zed docs commit](https://github.com/vanhiep99w/zed-spring-tools/commit/d30e7ded35a35e4b79c160e1de34d7274cdb1026).
