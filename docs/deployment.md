# Azure deployment

Each environment runs in its own resource group in North Europe (`northeurope`). Production currently uses the same sizing and backup settings as beta:

| Resource | Beta setting |
|---|---|
| Azure Container Apps (workload profiles environment, Consumption profile) | Web app: 0.25 vCPU / 0.5 GiB, exactly one replica, external HTTPS ingress, multiple-revision mode. Jobs: manual `migrate`, hourly `cleanup`. |
| Azure Database for PostgreSQL Flexible Server | PostgreSQL 16, Burstable `Standard_B1ms`, 32 GiB, private access only (delegated subnet and private DNS), TLS required, 7-day point-in-time backups. |
| Azure Container Registry | Basic. Images are pulled by a user-assigned managed identity; the admin user is disabled. |
| Azure Key Vault | Database passwords and, when enabled, the Discord client secret, read by the managed identity. |
| Log Analytics | 30-day retention with a 0.3 GB daily cap. |
| Budget and alerts (optional) | USD 50 monthly budget (50%, 80% actual; 100% forecast) and a PostgreSQL storage alert, sent to `ALERT_EMAIL`. |

The subscription-scoped deployment stack uses [`infra/stack.bicep`](../infra/stack.bicep) to create the resource group and deploy [`infra/main.bicep`](../infra/main.bicep) into it. Stack names are `perks-and-pawns-beta-neu` and `perks-and-pawns-production-neu`. Use separate resource groups for beta and production, even across subscriptions: stacks must not manage the same resources. `appName` (default `perks-and-pawns`) is used to derive resource names. If you already deployed the beta, retain its original `APP_NAME` and resource group name to target the existing resources.

**Production readiness:** This configuration does not add a PostgreSQL delete lock, high availability, geo-redundancy, or long-term backups. Add appropriate deletion protection and backup/restore procedures before relying on it for production data.

## Cost assumptions

At public North Europe retail prices (USD, 730 hours/month): PostgreSQL B1ms with 32 GiB storage is about $17, the Basic registry about $5, and one always-on 0.25 vCPU / 0.5 GiB replica about $4–14 depending on how much of the time it is serving requests, assuming the subscription's monthly Container Apps free grant is unused. That gives roughly **$26–36/month** before Key Vault operations, log ingestion beyond the cap, backup storage beyond the free allowance, bandwidth and tax. Each player polls every 1.5 seconds while a game is open (about 4,800 requests per two-player game-hour), which counts towards Container Apps request billing beyond the free grant.

Prices and quotas were not checked against a specific subscription. Budget alerts notify; they do not stop charges.

## One-time setup

The bootstrap task uses your existing Azure CLI and GitHub CLI logins to configure these prerequisites:

```sh
az login
gh auth login
mise run bootstrap-beta
mise run bootstrap -- --environment production
```

Install `mise`, `uv`, Azure CLI and GitHub CLI first. Run the bootstrap separately for each environment. `mise run bootstrap` defaults to beta; `bootstrap-beta` remains an alias. The task uses the active Azure CLI subscription and the `origin` GitHub remote by default; select a subscription with `az account set --subscription <subscription-id>`, or override these with `--subscription` and `--repo`. The signed-in Azure user needs permission to create Entra applications, register providers, and assign subscription-wide roles; the GitHub user needs repository administration access. The task prompts for a deployment reviewer, confirms the target and subscription-wide permissions before changes, and securely prompts for missing database passwords. It does not overwrite existing secrets or conflicting environment variables. If interrupted after creating an Entra app, rerun with the printed `--client-id` and the same environment. Existing environment protections are checked, not overwritten.

On plans that do not support required reviewers for this repository, explicitly choose `unreviewed` at the prompt or use `--allow-unreviewed` only after restricting repository write access. To supply the review policy on the command line, specify `--reviewer <github-username>` or `--allow-unreviewed`; `--yes` confirms the subscription-wide grants. Optionally override `--resource-group` or `--app-registration-name`; use `mise run bootstrap -- --help` for all options. Provider registration can take several minutes.

The bootstrap reads the repository's GitHub OIDC subject format, including immutable owner and repository IDs when enabled. To repair credentials created by an earlier bootstrap with name-only subjects, rerun with `--client-id <AZURE_CLIENT_ID>`; the task updates only matching legacy credentials after confirmation. Other credential drift and custom OIDC subject templates require manual review. Find the client ID with `gh variable get AZURE_CLIENT_ID --env beta` (or `--env production`). Existing environment secrets are left unchanged.

For manual setup:

1. Select the Azure subscription and register providers. The deployment stack creates the resource group; it does not need to exist beforehand.

   ```sh
   az account set --subscription <subscription-id>
   for ns in Microsoft.App Microsoft.ContainerRegistry Microsoft.DBforPostgreSQL Microsoft.KeyVault Microsoft.ManagedIdentity Microsoft.Network Microsoft.OperationalInsights Microsoft.Insights Microsoft.Consumption; do az provider register -n "$ns"; done
   ```

2. Create an Entra app registration (or user-assigned identity) for each environment with a federated credential for the repository's exact OIDC subject prefix followed by `:environment:beta` or `:environment:production`. The bootstrap also maintains a `:ref:refs/heads/main` credential for compatibility with earlier workflows. Get the prefix from `gh api repos/<owner>/<repo>/actions/oidc/customization/sub --jq .sub_claim_prefix`; immutable subjects include owner and repository IDs. If a custom subject template is enabled, inspect the actual token claims and configure the matching subjects instead. Grant it **Contributor**, **Role Based Access Control Administrator**, and **AcrPush** at subscription scope: the identity must create the resource group and subscription stack before a resource-group-scoped assignment could exist. The template assigns AcrPull and Key Vault Secrets User to the app identity.
3. In the GitHub repository, create the `beta` and `production` environments with required reviewers and restrict each to the `main` branch. Required reviewers on private repositories need GitHub Pro, Team or Enterprise; otherwise make the repository public or limit write access, because anyone who can run workflows on `main` can release.
4. For each environment add environment variables `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, and its resource group: `AZURE_RESOURCE_GROUP` for beta or `AZURE_PRODUCTION_RESOURCE_GROUP` for production. Optionally set `APP_NAME` and `ALERT_EMAIL` per environment. Add environment secrets `POSTGRES_ADMIN_PASSWORD` and `APP_DB_PASSWORD` (long random values, e.g. `openssl rand -base64 32`). Set the optional `FEEDBACK_ADMIN_PASSWORD` environment secret to a strong, unique password to enable `/feedback`; sign in as `feedback`. Without it, review is disabled. The preview uses placeholders, not environment secrets. Existing beta repository variables still work as fallbacks; environment variables take precedence. Production uses a distinct resource-group variable so the old beta repository variable cannot target beta by accident.

### Optional custom domain

First deploy without a custom domain to create the Container Apps environment and app. Configure DNS ownership and a certificate in that Container Apps environment using the [Azure custom domain instructions](https://learn.microsoft.com/azure/container-apps/custom-domains-certificates). The certificate must cover the hostname and its resource ID must belong to the same Container Apps environment. Set both GitHub environment variables `CUSTOM_DOMAIN` and `CUSTOM_DOMAIN_CERTIFICATE_ID` for beta, or `PRODUCTION_CUSTOM_DOMAIN` and `PRODUCTION_CUSTOM_DOMAIN_CERTIFICATE_ID` for production, then redeploy. Alternatively rerun bootstrap with `--custom-domain <hostname> --custom-domain-certificate-id <certificate-resource-id>` and the same `--client-id`. Bootstrap will not overwrite conflicting values.

The template manages the app's custom hostname bindings: an empty domain removes bindings previously configured outside the template. Configure DNS before enabling the variables; the deployment binds the certificate with SNI and the final smoke test checks the HTTPS custom hostname. Removing a domain requires clearing both variables and redeploying. Certificate provisioning and renewal are managed separately from this stack.

### Moving from Sweden Central

The beta was first attempted in Sweden Central, where PostgreSQL Burstable capacity was unavailable. A resource group cannot change region, and Key Vault and registry names stay reserved after deletion, so North Europe uses a new resource group (`rg-perks-and-pawns-beta-neu`) and a new stack (`perks-and-pawns-beta-neu`). Set `AZURE_RESOURCE_GROUP` to the new group. The earlier stack `perks-and-pawns-beta` and its group `rg-perks-and-pawns-beta` hold no database or game data; remove them with `az stack sub delete --name perks-and-pawns-beta --action-on-unmanage deleteAll`. Key Vault keeps the deleted vault for 30 days.

### Discord sign-in (optional)

Sign-in is off until both a client ID and secret are configured for an environment; a deployment without them still serves games.

1. In the [Discord Developer Portal](https://discord.com/developers/applications), create an application and copy its client ID and client secret. Under **OAuth2 > Redirects**, add `https://<host>/api/auth/discord/callback`, where `<host>` is the environment's custom domain, or otherwise its Container Apps address (`https://ca-<appName>.<environment default domain>`, printed in the **Deploy** summary). One Discord application can list the redirect URIs of both environments.
2. Add the environment variable `DISCORD_CLIENT_ID` and the environment secret `DISCORD_CLIENT_SECRET` to `beta`, `production` or both, then run **Deploy** for that environment. The secret is stored in Key Vault as `discord-client-secret` and surfaced to the web app as `DISCORD_CLIENT_SECRET`. The app also receives `DISCORD_CLIENT_ID` and `PUBLIC_URL`, which the template sets from the custom domain when there is one. Only the `openid` scope is requested.
3. To rotate the secret, create a new one in the Developer Portal, update the GitHub secret, run **Deploy** and restart the app revision (`az containerapp revision restart`) so it reads the new value. Changing the custom domain changes the redirect URI, so register the new one first.

Sign-in cookies are marked `Secure` and use the `__Host-` prefix because `PUBLIC_URL` is HTTPS.

## Releasing

Run **Deploy** from the Actions tab on `main` and select `beta` or `production`. When required reviewers are configured, both the preview and deployment jobs require approval; review the preview before approving deployment.

1. The preview shows a subscription deployment what-if without changing anything. It uses placeholder passwords and previews the foundation phase, not stack detachments or the later image and workload phases.
2. The deployment then:
   - deploys the foundation (network, database, registry, Key Vault, environment);
   - builds the image and pushes it to the registry, pinned by digest;
   - updates the jobs to the new image while the web app keeps its current image;
   - runs the `migrate` job inside the virtual network (applies migrations as the server administrator and creates or updates the `game_app` runtime role, which can only read and write game data);
   - creates a new revision with no traffic, checks its own URL (`/readyz` and `/`), then moves all traffic to it. If the check fails, traffic stays on the previous revision and the workflow fails.

On the first release the web app is created only after migrations have run, and there is no previous revision to switch from.

The subscription stack uses `detachAll` and no deny assignments. During the foundation phase, existing app and job resources are temporarily detached from stack management and are reattached in the workload phase; they are not deleted. If a release stops between phases, inspect the stack and rerun the release. A standard deployment what-if does not show stack detachments.

Migrations must stay backward compatible with the previous release, because the previous revision keeps serving while they run. They are never reversed automatically.

## Operating

- **Rollback:** `az containerapp ingress traffic set -g <rg> -n ca-<appName> --revision-weight <previous-revision>=100`. The previous revision name is in the workflow summary; `az containerapp revision list -g <rg> -n ca-<appName> -o table` lists recent ones.
- **Logs:** Container Apps console logs are in the Log Analytics workspace (`ContainerAppConsoleLogs_CL`). The server never logs seat tokens, invite URLs or board state.
- **Rotate database passwords:** update the appropriate environment's GitHub secrets and run **Deploy** for that environment; the migrate job resets the runtime role password and Key Vault receives the new values. Restart the app revision afterwards (`az containerapp revision restart`) so it reads the new secret. Changing the administrator password is applied by the Bicep deployment.
- **Feedback review:** update the `FEEDBACK_ADMIN_PASSWORD` secret for the target environment and run **Deploy** to enable or rotate access. The password is stored in Key Vault and served only over HTTPS. Discarding a message permanently deletes it.
- **Cleanup:** the hourly `cleanup` job deletes unfinished games inactive for 24 hours, seat credentials for finished games inactive for 24 hours, expired sign-in sessions, and accounts that never chose a username within 24 hours. Finished games and their events are never deleted by the application.
- **Scaling:** keep one replica until load is measured. Games are safe to share across replicas, but room-creation rate limits are per replica.

## Backups, restore and retained history

Point-in-time restore covers the last 7 days (configurable up to 35). Finished games are retained indefinitely in the live database, which is not the same as an indefinite backup: export the history periodically if it must outlive the server.

- **Restore** into a new server and verify it before switching anything: `az postgres flexible-server restore -g <rg> -n <new-server> --source-server <server> --restore-time <UTC time>`. Do not restore over the live server.
- **Export** finished games from inside the virtual network (for example a one-off Container Apps job running `pg_dump --table=games --table=game_events`).
- The beta does not deploy a PostgreSQL delete lock; add deletion protection before production. An existing lock is not removed by the stack. Export retained history before decommissioning the server.

## Database schema

`games` holds the current versioned JSON snapshot of each game, its revision, status and result. `game_seats` holds a SHA-256 digest of each player's seat token and when it was last used. `game_events` is the ordered history of each game (created, joined, setup, bans, power offers and uses, moves, result). Every accepted action locks its game row and commits the snapshot and its events in one transaction, so concurrent requests cannot overwrite each other. `feedback` stores submitted messages and their creation times separately; the application role can insert, read and delete feedback. Feedback is not removed by the game cleanup job.

Accounts hold the minimum needed to recognize a returning player. `users` has a random ID, the chosen username (unique regardless of case; empty until chosen), a creation time, and the player's rating, peak rating and rated-game count. `user_identities` links an identity provider and its opaque subject identifier (Discord's user ID) to a user; no name, email, avatar or token from the provider is stored. `user_sessions` holds a SHA-256 digest of each sign-in session token and its expiry. `game_seats.user_id` links a seat to the signed-in player who owns it, and `rating_history` keeps one row per player per rated game. `game_players` mirrors each seat's owner for profile histories; unlike `game_seats` it is kept after a game finishes. Deleting a user cascades to its identities, sessions, rating history and game links (the games themselves remain), and deleting a game cascades to its links.
