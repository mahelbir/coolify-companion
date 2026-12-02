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
- `src/features/<page>/` holds one page's logic: its settings schema, its state schema, its scheduled task and its
  services. Its routes live in `src/routes/<page>/`, its views in `src/views/pages/<page>/`, its tests in
  `tests/<kind>/`. A feature imports `src/lib/`, never another feature.
- `src/lib/` holds the shared pieces; reuse them before writing new ones:
  - `docker.js`: the Docker client, Coolify container listing with its labels, grouping by resource, exec in a
    container.
  - `coolify.js`: Coolify API address discovery, token check, deploy, dashboard address.
  - `settings.js`: `settings` (user choices, `settings.json`) and `state` (runtime facts, `state.json`), both
    `@mahelbir/settings` instances validated by the per-feature schemas, written through their patch helpers.
  - `resource-list.js`: search, filters, Project › Environment grouping and pagination for any per-resource list.
  - `host-fs.js`: maps a host path to where the container sees it.
  - `tasks.js`: `defineTask` gives a task one-at-a-time runs; `src/features/tasks.js` lists the scheduled ones that
    `src/plugins/tasks.js` runs on an interval. A task decides itself which of its items are due.
- Data lives in the `data/` folder: the two JSON files plus generated keys. Stored text is plain; files are
  owner-only.

## Views

- `src/views/layouts/app.njk` is the page shell; a page extends it and fills `content`. Render pages with
  `reply.page`, which adds the shell context (nav, login state, CSRF token, CSP nonce, Coolify link). Report
  an action's outcome with `reply.toast`; it reaches the toast stack through an htmx trigger.
- Every htmx request and page load shows the top busy bar, and the button that started a request shows a spinner
  (`public/assets/busy.js`, `src/styles/app.css`). Polling uses an `every` trigger with the `pollInterval` global and
  stays silent; a confirm dialog's spinner lands on the button that opened it.
- Macros: shared UI pieces in `src/views/components/ui.njk`, per-resource list pieces in
  `src/views/components/resource-list.njk`; reach for them before writing new markup.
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

## Security model

- The login is on by default. One password guards every page; health,
  static assets and the login page stay open. Coolify generates it on the first deploy and shows it in the resource's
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
- The container is privileged with the host PID namespace, the Docker socket and the host root mounted. Treat
  every path, command argument and label from Docker or the host as untrusted input.

## Rules

- **A battle-tested package before own code.** Look first in Node's built-ins, then `es-toolkit`, `melperjs` and
  the installed dependencies, then a popular maintained npm package. Write it by hand only when no package fits.
  Adding a dependency is the user's call: ask first.
- **Code style = Google TypeScript Style, tool-enforced** (Prettier, ESLint). Kebab-case files and folders, named
  exports except where Fastify autoload needs a default export.
- **No comments.** JSDoc only for a type the editor would miss or misread: a value of several kinds that includes an
  object, a fixed set of values, or a library type the code extends.
- **A boolean reads as a question**: `is`/`has`/`can`/`should` etc. on every variable, field, prop, setting and
  return. A key mirroring a platform's own name keeps it (`disabled`, `checked`).
- HTTP status codes come from `StatusCodes` in `http-status-codes`.
- Validate request input with Zod schemas on the route (`@fastify/type-provider-zod`); lenient query parsing
  falls back to defaults instead of failing.
- A module-level constant earns a name once it is used twice, or when it is a tuning value, a pattern or data.
- Independent awaits run together (`Promise.all`).
- A Coolify resource is one row, keyed by its compose project; the key is a map key in settings and state, never
  part of a dot path. A choice inside a resource (a database, an image) is stored as an exclusion, so anything new
  in it is covered.
- Updates compare a tag's registry digest with the running image's `RepoDigests` and never pull to compare; a newer
  image is pulled right before its deploy, since Coolify before 4.7.7 does not pull on an API deploy of a service.
- Paths shown to the user and stored in settings are host paths; convert with `host-fs.js` only at the file
  system call.
- Never block a request on long work: start it as a task and let the page poll its state.

## Tests

Vitest; `tests/unit/` for pure logic, `tests/routes/` for routes through `fastify.inject`. Docker, Coolify and the
host are faked at the module boundary.

`tests/e2e/` holds Playwright tests against the real image on the local Docker daemon. Each run builds a disposable
stack from `tests/e2e/stack.js` and `tests/e2e/compose.yaml`, which extends the root compose service: a fake Coolify
API, a fake ufw-manager, a local registry whose tag moves to make an image outdated, and labelled containers that pose
as Coolify resources. It removes every container, volume and built image it made, so a run starts from the same state
and leaves nothing behind. Never point it at a Docker host that runs a real Coolify.
