# Azure beta deployment

The beta runs in one resource group in Sweden Central (`swedencentral`):

| Resource | Beta setting |
|---|---|
| Azure Container Apps (workload profiles environment, Consumption profile) | Web app: 0.25 vCPU / 0.5 GiB, exactly one replica, external HTTPS ingress, multiple-revision mode. Jobs: manual `migrate`, hourly `cleanup`. |
| Azure Database for PostgreSQL Flexible Server | PostgreSQL 16, Burstable `Standard_B1ms`, 32 GiB, private access only (delegated subnet and private DNS), TLS required, 7-day point-in-time backups, delete lock. |
| Azure Container Registry | Basic. Images are pulled by a user-assigned managed identity; the admin user is disabled. |
| Azure Key Vault | Database passwords, read by the managed identity. |
| Log Analytics | 30-day retention with a 0.3 GB daily cap. |
| Budget and alerts (optional) | USD 50 monthly budget (50%, 80% actual; 100% forecast) and a PostgreSQL storage alert, sent to `ALERT_EMAIL`. |

Everything is defined in [`infra/main.bicep`](../infra/main.bicep). `appName` (default `perks-and-pawns`) is the only value used to derive resource names. If you already deployed the beta, retain its original `APP_NAME` to target the existing resources.

## Cost assumptions

At public Sweden Central retail prices (USD, 730 hours/month): PostgreSQL B1ms with 32 GiB storage is about $19, the Basic registry about $5, and one always-on 0.25 vCPU / 0.5 GiB replica about $4–14 depending on how much of the time it is serving requests, assuming the subscription's monthly Container Apps free grant is unused. That gives roughly **$28–38/month** before Key Vault operations, log ingestion beyond the cap, backup storage beyond the free allowance, bandwidth and tax. Each player polls every 1.5 seconds while a game is open (about 4,800 requests per two-player game-hour), which counts towards Container Apps request billing beyond the free grant.

Prices and quotas were not checked against a specific subscription. Budget alerts notify; they do not stop charges.

## One-time setup

1. Create the resource group and register providers:

   ```sh
   az group create -n rg-perks-and-pawns-beta -l swedencentral
   for ns in Microsoft.App Microsoft.ContainerRegistry Microsoft.DBforPostgreSQL Microsoft.KeyVault Microsoft.Network Microsoft.OperationalInsights Microsoft.Insights Microsoft.Consumption; do az provider register -n $ns; done
   ```

2. Create an Entra app registration (or user-assigned identity) for GitHub Actions with a federated credential for `repo:<owner>/<repo>:environment:beta`, plus one for `repo:<owner>/<repo>:ref:refs/heads/main` (the read-only preview job). Grant it, on the resource group: **Contributor**, **Role Based Access Control Administrator** (the template assigns AcrPull and Key Vault Secrets User to the app identity), and **AcrPush**.
3. In the GitHub repository, create the `beta` environment with a required reviewer and restrict it to the `main` branch. Required reviewers on private repositories need GitHub Pro, Team or Enterprise; otherwise make the repository public or limit write access, because anyone who can run workflows on `main` can release.
4. Add repository variables `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_RESOURCE_GROUP`, optionally `APP_NAME` and `ALERT_EMAIL`, and `beta` environment secrets `POSTGRES_ADMIN_PASSWORD` and `APP_DB_PASSWORD` (long random values, e.g. `openssl rand -base64 32`).

## Releasing

Run **Deploy beta** from the Actions tab on `main`.

1. **preview** shows an infrastructure what-if without changing anything.
2. **deploy** waits for environment approval, then:
   - deploys the foundation (network, database, registry, Key Vault, environment);
   - builds the image and pushes it to the registry, pinned by digest;
   - updates the jobs to the new image while the web app keeps its current image;
   - runs the `migrate` job inside the virtual network (applies migrations as the server administrator and creates or updates the `game_app` runtime role, which can only read and write game data);
   - creates a new revision with no traffic, checks its own URL (`/readyz` and `/`), then moves all traffic to it. If the check fails, traffic stays on the previous revision and the workflow fails.

On the first release the web app is created only after migrations have run, and there is no previous revision to switch from.

Migrations must stay backward compatible with the previous release, because the previous revision keeps serving while they run. They are never reversed automatically.

## Operating

- **Rollback:** `az containerapp ingress traffic set -g <rg> -n ca-<appName> --revision-weight <previous-revision>=100`. The previous revision name is in the workflow summary; `az containerapp revision list -g <rg> -n ca-<appName> -o table` lists recent ones.
- **Logs:** Container Apps console logs are in the Log Analytics workspace (`ContainerAppConsoleLogs_CL`). The server never logs seat tokens, invite URLs or board state.
- **Rotate database passwords:** update the GitHub secrets and run **Deploy beta**; the migrate job resets the runtime role password and Key Vault receives the new values. Restart the app revision afterwards (`az containerapp revision restart`) so it reads the new secret. Changing the administrator password is applied by the Bicep deployment.
- **Cleanup:** the hourly `cleanup` job deletes unfinished games inactive for 24 hours and seat credentials for finished games inactive for 24 hours. Finished games and their events are never deleted by the application.
- **Scaling:** keep one replica until load is measured. Games are safe to share across replicas, but room-creation rate limits are per replica.

## Backups, restore and retained history

Point-in-time restore covers the last 7 days (configurable up to 35). Finished games are retained indefinitely in the live database, which is not the same as an indefinite backup: export the history periodically if it must outlive the server.

- **Restore** into a new server and verify it before switching anything: `az postgres flexible-server restore -g <rg> -n <new-server> --source-server <server> --restore-time <UTC time>`. Do not restore over the live server.
- **Export** finished games from inside the virtual network (for example a one-off Container Apps job running `pg_dump --table=games --table=game_events`).
- The server has a `CanNotDelete` lock. Remove it deliberately (`az lock delete`) only when decommissioning, after exporting.

## Database schema

`games` holds the current versioned JSON snapshot of each game, its revision, status and result. `game_seats` holds a SHA-256 digest of each player's seat token and when it was last used. `game_events` is the ordered history of each game (created, joined, setup, bans, power offers and uses, moves, result). Every accepted action locks its game row and commits the snapshot and its events in one transaction, so concurrent requests cannot overwrite each other.
