# Coolify Companion

A small web panel that runs next to [Coolify](https://coolify.io) and handles server chores Coolify leaves out.

- **Updates**: checks the images of the resources you pick on a schedule and redeploys the resource through the
  Coolify API when a newer image is out. Any image of a resource can be left out of the checks.
- **Backups**: fills a "ready" folder for your off-site backup tool (Duplicati, restic, rclone, …). It hard-links
  finished Coolify database backups into it and takes consistent snapshots of SQLite databases in the resources you
  pick. Any database of a resource can be left out.
- **Firewall**: manages UFW rules for Docker through [ufw-manager](https://github.com/mahelbir/ufw-manager).

Coolify Companion is not affiliated with or endorsed by Coolify or coolLabs.

## Screenshots

![Updates: one row per Coolify resource with its images, check interval and last result](docs/images/updates.png)

<p>
  <img src="docs/images/backups.png" alt="Backups: the ready folder and the SQLite databases found in each resource, one of them left out" width="49%">
  <img src="docs/images/firewall.png" alt="Firewall: rule templates, the add form and the UFW rules sorted by port" width="49%">
</p>

## Requirements

- Coolify 4.0.0-beta.381 or later, with API access turned on and a token that can deploy.
- For Firewall: [ufw-manager](https://github.com/mahelbir/ufw-manager) on the same server.

## Installation

1. In Coolify, add a resource from this repository with the Docker Compose build pack, give it a domain and deploy.
2. Log in with `SERVICE_PASSWORD_COMPANION` from the resource's environment variables. Empty it only behind an
   authenticating proxy: that turns the login off.
3. Paste the Coolify API token in Settings.

The container runs privileged with the host root and the Docker socket mounted. The other environment variables are in
`.env.example`.

## Updating

Press Redeploy on the resource in Coolify. It pulls the latest commit and rebuilds; settings stay in `data/`.

## Development

Requires Node.js 26 and pnpm.

```sh
pnpm install
pnpm dev
```

`pnpm test` runs the tests, `pnpm lint` checks the code and `pnpm build` builds the stylesheet. `pnpm test:e2e` runs
the browser tests against a throwaway Docker stack; it needs Docker and a one-time
`pnpm exec playwright install chromium`. `pnpm sync:theme`
copies the stylesheets, fonts and icons from a Coolify release tag in a local `.reference/coolify` checkout.

## Support

If this project helps you, please consider giving it a [Star ⭐️](https://github.com/mahelbir/coolify-companion) on GitHub.
This will encourage us to continue developing and maintaining this project.

## License

GNU Affero General Public License v3.0 or later. Please see [License File](LICENSE) for more information. Material
copied from Coolify keeps its own license; see [NOTICE](NOTICE).
