# Contributing

[Project overview](README.md) · [Gameplay](docs/gameplay.md) · [Azure deployment](docs/deployment.md)

## Local development

| Prerequisite | When needed |
| --- | --- |
| Node.js 22.12+ and npm | Always |
| Apple's [`container`](https://github.com/apple/container) CLI | macOS with the managed local database. Run `container system start` first. |
| Your own PostgreSQL 16+ server | If not using the managed database. Set the connection variables below before starting. |

```sh
npm install
npm run dev
```

Open the URL printed at startup. Vite hot reload uses the same port.

- With no database variables set, the server starts or reuses PostgreSQL 16 in `pawns-and-perks-dev-pg` on `127.0.0.1:55432`. It stays running after the app stops; stop it with `container stop pawns-and-perks-dev-pg`.
- `npm run dev` applies migrations at startup. Point it at a development database, not production.
- To try an invite, open it in a second browser or profile. Both players must reach the same server; `localhost` only works on the host machine.

### Configuration

| Input | Required? | Value or default |
| --- | --- | --- |
| `DATABASE_URL` or `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` | Required for your own database or a standalone production server | Connection URL or standard PostgreSQL connection variables. In development, setting any of these disables the managed database. |
| `DATABASE_SSL` | Optional | TLS with certificate verification by default; set to `disable` for a trusted local server without TLS. |
| `PORT` | Optional | `3000`; development picks a free port if the default is busy. An explicitly set port must be available. |
| `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` | Both required for Discord sign-in | Set both or neither. With neither, sign-in is disabled. |
| `PUBLIC_URL` | Required for Discord sign-in outside development | Use the address players actually open. Defaults to `http://localhost:<actual-port>` in development. HTTP is accepted only for localhost. |
| `APP_DB_USER`, `APP_DB_PASSWORD` | Optional pair for migrations | Creates or updates the restricted runtime database role during `npm run migrate`. |
| `TRUST_PROXY` | Optional | Set to `true` only behind a trusted reverse proxy. |
| `FEEDBACK_ADMIN_PASSWORD` | Optional | Use a strong, unique password to enable `/feedback`. Sign in as `feedback`. Use HTTPS outside local development; HTTP Basic sends credentials on each request. Discarding a message deletes it permanently. |

For local sign-in, create an app in the [Discord Developer Portal](https://discord.com/developers/applications). Set a fixed `PORT`, start the server with both Discord variables, and register the printed callback URI under **OAuth2 > Redirects**. Open the app at `PUBLIC_URL` so the callback and cookie use the right origin.

## Tests and builds

| Command | Purpose |
| --- | --- |
| `npm test` | Run the test suite. PostgreSQL integration tests are skipped without `TEST_DATABASE_URL`. |
| `npm run test:integration` | Run the integration suite only. Set `TEST_DATABASE_URL` to a role that can create databases; each run creates and drops its own test database. |
| `npm run build` | Type-check and build the client into `dist/` and server into `dist-server/`. |
| `npm run migrate` | Apply migrations using the configured database role. |
| `npm start` | Serve the production build. `/healthz` checks liveness; `/readyz` checks database connectivity and migrations. |
| `npm run cleanup` | Remove expired games, seats, sessions, and unclaimed accounts. See [retention](docs/gameplay.md#retention). |

With the managed development database running:

```sh
TEST_DATABASE_URL=postgres://postgres:devpass@127.0.0.1:55432/postgres npm run test:integration
```

For a local production smoke check, build, migrate, then start against your development database. The [Dockerfile](Dockerfile) packages the same server as a non-root image; see [Azure deployment](docs/deployment.md) for releases.

## UI reference

See [DESIGN.md](DESIGN.md) for visual conventions. Oxanium (interface) and DM Mono (coordinates and data) are bundled through Fontsource with Latin subsets and swap loading; the app does not request Google Fonts.
