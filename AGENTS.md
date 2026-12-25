# coolify-companion

A web panel, deployed next to Coolify on each server, for the chores Coolify leaves out: image updates, backup
staging, UFW rules and more. A public project: every decision serves any supported Coolify install, not one setup. Every
user-facing text is English.

## Architecture

- Single ESM package, Node + pnpm, JavaScript. Scripts and dependencies: @package.json
- Fastify. `src/build.js` builds the app, `src/app.js` autoloads `src/plugins/` then `src/routes/`, where a folder
  is a URL prefix.
- Server-rendered Nunjucks views through `@fastify/view`, Alpine for in-page state, htmx for partial updates,
  Tailwind 4. No client bundle: vendor scripts are served straight from `node_modules` by `src/plugins/static.js`.
  Templates link every static file through the `assetUrl` and `vendorUrl` globals (`src/lib/assets.js`), which add a
  content fingerprint, so a changed file never reaches a browser from cache; pages are sent uncached.
- `src/features/<page>/` holds one page's logic: its settings schema, its state schema, its scheduled task, its
  services and its operations. Its routes live in `src/routes/<page>/`, its views in `src/views/pages/<page>/`, its
  tests in `tests/<kind>/`. A feature imports `src/lib/`, never another feature.
- Everything the panel shows or does is an operation, so every client runs the same code: `defineOperation`
  (`src/lib/operations.js`) binds a name, a description and an input schema to the work, and
  `src/features/operations.js` lists them all. The operation owns the checks, the lock around a read-then-save, the
  save and the message. A client is a thin adapter that turns its own input into the operation's plain JSON and shows
  the outcome; the site's adapter is `src/lib/operation-routes.js`, the MCP server's is `src/lib/operation-tools.js`.
  ESLint keeps routes away from services, settings and Docker, and `tests/routes/operations.test.js` and
  `tests/routes/mcp.test.js` fail when the site or the MCP tools drift from the list.
- Coolify's own MCP server is reachable through the panel's one as a plain proxy: whatever the panel has no operation
  for goes to Coolify as it came, and the answer comes back unchanged (`src/features/mcp/coolify-upstream.js`). The code
  never names a Coolify tool, prompt or permission, so a new Coolify version needs no change here.
- `src/lib/` holds the shared pieces, one concern per file, named for what it serves; list it and reuse what fits
  before writing a helper.
- Background work is a task: `defineTask` (`src/lib/tasks.js`) gives it one-at-a-time runs; `src/features/tasks.js`
  lists the scheduled ones that `src/plugins/tasks.js` runs on an interval. A task decides itself which of its items
  are due. Never block a request on long work: start it as a task and let the page poll its state.
- Data lives in the `data/` folder: `settings.json` (user choices) and `state.json` (runtime facts), both
  `@mahelbir/settings` instances in `src/lib/settings.js`, validated by the per-feature schemas and written through
  their patch helpers, plus generated keys. Stored text is plain; files are owner-only.

## Views

- `src/views/layouts/app.njk` is the page shell; a page extends it and fills `content`. Render pages with
  `reply.page`, which adds the shell context (nav, login state, CSRF token, CSP nonce, Coolify link). Report
  an action's outcome with `reply.toast`; it reaches the toast stack through an htmx trigger.
- Every htmx request and page load shows the top busy bar, and the button that started a request shows a spinner
  (`public/assets/busy.js`, `src/styles/app.css`). Polling uses an `every` trigger with the `pollInterval` global and
  stays silent; a confirm dialog's spinner lands on the button that opened it.
- Macros live in `src/views/components/`; reach for them before writing new markup. A per-resource list takes its
  search, filters, Project › Environment grouping and pagination from `src/lib/resource-list.js`.
- A value a page shows that the code also acts on (a duration, a limit, an example format) comes from the code's
  constant, through the route's context or a view global, never typed into a template. Globals and filters are
  registered in `configureViewEnvironment` (`src/plugins/view.js`); a test that renders a template reuses it.
- A list page renders its list block in its own template; when `request.htmxTarget` names that block, the route
  renders only the block. The search box sits outside the swapped block so typing keeps focus.
- A control that saves on change posts at once, keeps only its latest queued request and swaps nothing; the page
  keeps what the user picked. When counts change, the route fires the list's refresh event instead; the list
  listens for it on the document, since the row that sent it may be gone, and morphs so open edits survive. Small
  unsafe requests are sent with keepalive, which browsers cap in size, so a save outlives a page change
  (`public/assets/busy.js`).
- The look is Coolify's: reuse its utility classes (`button`, `input`, `box`, `menu-item`, `data-table`, …) and
  copy markup from Coolify views when a component is missing. Coolify's CSS keys on wrapper classes (layer card,
  form wrapper, sidebar nav, mobile sheet), so port a component's whole structure, not only its leaf classes. On
  phones a table row stacks into a card with a label per cell (`mobile-stack` in `src/styles/app.css`). The
  stylesheets, fonts and icons are synced by `scripts/sync-theme.js` from a Coolify tag; never edit the synced files,
  re-run the script. Dark is the default theme.

## Tests

Vitest; `tests/unit/` for pure logic, `tests/routes/` for routes through `fastify.inject`. Docker, Coolify and the
host are faked at the module boundary.

`tests/e2e/` holds Playwright tests against the real image on the local Docker daemon. Each run builds a disposable
stack from `tests/e2e/stack.js` and `tests/e2e/compose.yaml`, which extends the root compose service: a fake Coolify
API, a fake ufw-manager, a local registry whose tag moves to make an image outdated, and labelled containers that pose
as Coolify resources. It removes every container, volume and built image it made, so a run starts from the same state
and leaves nothing behind. Never point it at a Docker host that runs a real Coolify.

## Security model

- The login is on by default. One password guards every page; health,
  static assets, the login page and the sessionless routes stay open. Coolify generates it on the first deploy and shows it in the resource's
  environment variables; outside Coolify it comes from `.env`. A weak password stops the app at start, and the
  strength rules in `src/config/schema.js` must keep accepting the value Coolify generates. An empty one turns the
  login off for setups behind an authenticating proxy; then anything that reaches the panel, other containers on the
  `coolify` network included, controls the host, and the Settings page warns. `src/plugins/login.js` owns the guard,
  `src/lib/session.js` the signed session cookie, which ends on expiry, on logout or when the password changes.
  Cookie names carry a suffix derived from the instance's cookie key, so panels reached through one hostname, such as
  SSH tunnels on different `localhost` ports, keep separate cookies. The port is published on loopback only, and the
  panel reads no proxy headers.
- Every unsafe request carries the CSRF token: htmx sends it as a header from the body attributes, a plain form
  as a `_csrf` field.
- A sessionless route (`isSessionless` in its route config) is called by a program without a browser session, so it
  skips the login and the CSRF token and brings its own check. It lives under `/mcp` or `/.well-known`, the only paths
  an authenticating proxy has to let through; `tests/routes/operations.test.js` lists every one.
- MCP is off until the Settings page turns it on, and a connected tool can do everything the panel can. Coolify's own
  tools stay out until a separate switch includes them; then a connected tool also gets what the saved API token
  allows, past Coolify's IP allowlist, which sees only the panel. The panel is its own OAuth server, built on
  `oidc-provider` in `src/features/mcp/`: the administrator allows each tool on the `/connect` pages, which stay behind
  the login or the proxy. A caller nobody allowed leaves nothing on the disk and makes the panel fetch nothing: a client
  id carries its own signed description, and a connection is saved, its tokens hashed, only when an allowed tool
  collects them. Public addresses come from the saved setting, never from a request.
- `oidc-provider` is pinned to an exact version, because its support for client metadata documents changes in minor
  releases and `src/features/mcp/token-storage.js` reuses its memory adapter. An upgrade is done when
  `tests/routes/mcp.test.js` and `tests/e2e/mcp.spec.js` pass.
- The container is privileged with the host PID namespace, the Docker socket and the host root mounted. Treat
  every path, command argument and label from Docker or the host as untrusted input.

## Rules

- **Code style = Google TypeScript Style, tool-enforced** (Prettier, ESLint). Kebab-case files and folders, named
  exports except where Fastify autoload needs a default export.
- HTTP status codes come from `StatusCodes` in `http-status-codes`.
- An operation validates its input with its own Zod schema and words the error for the person who reads it; the route
  only decodes the form. The schema is strict, so a misspelled field is refused instead of falling back to a wider
  default. A list query drops what the schema refuses, so it falls back to defaults instead of failing. The login has
  no operation and validates on the route (`@fastify/type-provider-zod`).
- A module-level constant earns a name once it is used twice, or when it is a tuning value, a pattern or data.
- Independent awaits run together (`Promise.all`).
- A Coolify resource is one row, keyed by its compose project; the key is a map key in settings and state, never
  part of a dot path. A choice inside a resource (a database, an image) is stored as an exclusion, so anything new
  in it is covered.
- Updates compare a tag's registry digest with the running image's `RepoDigests` and never pull to compare; a newer
  image is pulled right before its deploy, since Coolify before 4.7.7 does not pull on an API deploy of a service.
- Paths shown to the user and stored in settings are host paths; convert with `src/lib/host-fs.js` only at the file
  system call.
- **DRY:** ALWAYS reuse the existing components, libs, utilities and classes before creating new ones. Shared logic
  lives in one parameterized source of truth — extract it, NEVER copy-paste.
- **A battle-tested package before own code:** PREFER the language's built-ins (Node's in JS), then the utility
  libraries (`es-toolkit`, `es-toolkit/compact`, `melperjs`), then the installed dependencies, then a popular maintained
  package at its latest stable version. Write it by hand only when nothing fits. Other languages follow the same order
  with their own ecosystem. Adding a dependency is my call: ask first.
- **No Comments:** NEVER write code comments. A JSDoc, PHPDoc etc. block holds type/syntax annotation only, NEVER
  descriptive prose. Default: no block. Code you do not change never gains one. A signature you write or change gets
  one only where the editor would miss or misread a type: a value of several kinds that includes an object; a fixed
  set of values such as an enum or a literal list; a library type the code extends with its own fields. A callback, a
  union of plain types, a nullable, a config value, a destructured parameter or a component's props is no reason on
  its own; in doubt, none. A pass never removes an existing block. Once a block exists, it annotates the whole
  signature, inferable tags included.
- **Naming: subject first, then property** — for every name, whatever it names (identifiers, files, routes, config
  keys, columns, cache keys and anything else): the thing it is about comes first, what about it follows, and a family
  of related names shares one subject prefix. One word per concept everywhere — the same thing keeps the same name
  across code, config, storage and URLs, never a synonym or a shortened form. No bare generic name such as `data`,
  `result`, `item`, `value`, `count`, `key` or `status`: each carries its subject. A name a platform, protocol or
  library fixes keeps that name.
- **A boolean reads as a question** — PREFER an `is`/`has`/`can`/`should`-style prefix, whatever kind of name it is.
  A boolean mirroring a platform's or library's own name keeps that name, such as `disabled` or `multiple`.
