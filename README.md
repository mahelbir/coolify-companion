# Coolify Companion

A small web panel that runs next to [Coolify](https://coolify.io) and handles server chores Coolify leaves out.

- **Updates**: checks the images of the resources you pick on a schedule and redeploys the resource through the
  Coolify API when a newer image is out. It also shows a newer version tag, such as `v5` while the resource runs `v4`;
  changing the tag in Coolify stays your call.
- **Backups**: fills a "ready" folder for your off-site backup tool (Duplicati, restic, rclone, …). It hard-links
  finished Coolify database backups into it and takes consistent snapshots of SQLite databases in the resources you
  pick.
- **Firewall**: manages UFW rules for Docker through [ufw-manager](https://github.com/mahelbir/ufw-manager).
- **AI tools**: lets Claude Code, Codex, Antigravity, OpenCode and other tools that speak
  [MCP](https://modelcontextprotocol.io) do everything you can do in the panel. Off until you turn it on.

Coolify Companion is not affiliated with or endorsed by Coolify or coolLabs.

## Screenshots

![Updates: one row per Coolify resource with its images, check interval and last result](docs/images/updates.png)

<p>
  <img src="docs/images/backups.png" alt="Backups: the ready folder and the SQLite databases found in each resource, one of them left out" width="49%">
  <img src="docs/images/firewall.png" alt="Firewall: rule templates, the add form and the UFW rules sorted by port" width="49%">
</p>

## Requirements

- Coolify 4.0.0 stable or later, with API access turned on.
- For Firewall: [ufw-manager](https://github.com/mahelbir/ufw-manager) on the same server.

## Installation

1. In Coolify, add a resource from this repository with the Docker Compose build pack, set `PORT` in its environment
   variables and deploy it.
2. Log in with `SERVICE_PASSWORD_COMPANION` from the resource's environment variables. An empty value turns the
   login off; leave it empty only behind an authenticating proxy.
3. Paste a Coolify API token that can deploy in **Settings**.

The container runs privileged with the host root and the Docker socket mounted. The other environment variables are in
`.env.example`.

## Connecting AI tools

1. Open **Settings** at the address your tools will use and turn on **AI tools (MCP)**. The address has to start with
   `https`, unless it is `localhost`.
2. Pick your tool there and copy its setup text. It holds only the address, so you can commit it.
3. Sign in from the tool. Your browser opens the panel, where you click **Allow**.

Each tool on each computer gets its own access, which you end with **Disconnect** in **Settings**. Tools that call from
the internet, such as Claude on the web, need a public `https` address on port 443.

Your tools can also use Coolify through the same connection:

1. In Coolify 4.1.0 or later, turn on the MCP server under **Settings > Advanced**.
2. In the panel, save a Coolify API token with the permissions your tools need. With `deploy` alone they cannot read
   anything, so add at least `read`.
3. Check **Include Coolify's tools** in the panel.

The panel forwards these calls to Coolify unchanged, and only for a tool you allowed. Coolify sees the panel's IP address
on them. If you limit Allowed IPs in Coolify, add the range shown in **Settings** there; your own computer does not have
to be on the list.

Behind an authenticating proxy, such as Cloudflare Access or Authelia, let only `/mcp` and `/.well-known` through
without its login. The panel checks every call to `/mcp` itself.

## Updating

Click **Redeploy** on the resource in Coolify. It pulls the latest commit and rebuilds.

## Development

Requires Node.js 26 and pnpm.

```sh
pnpm install
cp .env.example .env
pnpm dev
```

`pnpm test` runs the tests, `pnpm lint` checks the code and `pnpm build` builds the stylesheet. `pnpm test:e2e` runs
the browser tests against a throwaway Docker stack; it needs Docker and a one-time
`pnpm exec playwright install chromium`.

## Support

If this project helps you, please consider giving it a [Star ⭐️](https://github.com/mahelbir/coolify-companion) on
GitHub.
This will encourage us to continue developing and maintaining this project.

## License

GNU Affero General Public License v3.0 or later; see [LICENSE](LICENSE). Material copied from Coolify keeps its own
license; see [NOTICE](NOTICE).
