# Coolify Companion

A small web panel that runs next to [Coolify](https://coolify.io) and handles server chores Coolify leaves out.

- **Updates**: checks the images of the resources you pick on a schedule and redeploys the resource through the
  Coolify API when a newer image is out. It also shows a newer version tag, such as `v5` while the resource runs `v4`;
  changing the tag in Coolify stays your call.
- **Backups**: fills a "ready" folder for your off-site backup tool (Duplicati, restic, rclone, …). It hard-links
  finished Coolify database backups into it and takes consistent snapshots of SQLite databases in the resources you
  pick.
- **Firewall**: manages UFW rules for Docker through [ufw-manager](https://github.com/mahelbir/ufw-manager).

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

1. In Coolify, add a resource from this repository with the Docker Compose build pack. Import `.env.example` if Coolify
   offers it; otherwise copy its `PORT` into the resource's environment variables. Then deploy. The deploy fails while
   `PORT` is empty.
2. Log in with `SERVICE_PASSWORD_COMPANION` from the resource's environment variables. An empty value turns the
   login off; leave it empty only behind an authenticating proxy.
3. Paste a Coolify API token that can deploy in **Settings**.

The container runs privileged with the host root and the Docker socket mounted. The other environment variables are in
`.env.example`.

## Updating

Check that `PORT` has a value in the resource's environment variables, then click **Redeploy** on the resource in Coolify.
It pulls the latest commit and rebuilds; settings stay in `data/`.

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

If this project helps you, please consider giving it a [Star ⭐️](https://github.com/mahelbir/coolify-companion) on GitHub.
This will encourage us to continue developing and maintaining this project.

## License

GNU Affero General Public License v3.0 or later; see [LICENSE](LICENSE). Material copied from Coolify keeps its own
license; see [NOTICE](NOTICE).
