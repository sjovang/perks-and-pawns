# Azure deployment

[Project overview](../README.md) · [Local development](../CONTRIBUTING.md)

[Infrastructure](#infrastructure) · [Setup](#one-time-setup) · [GitHub environment variables and secrets](#github-environment-inputs) · [Releases](#releases) · [Operations](#operations) · [Backups](#backups-and-restore) · [Schema](#database-schema)

## Infrastructure

Beta and production use separate resource groups in North Europe (`northeurope`) with the same sizing. The subscription-scoped [stack](../infra/stack.bicep) creates the group and deploys the [resources](../infra/main.bicep).

| Environment | Stack | Resource group input |
| --- | --- | --- |
| `beta` | `perks-and-pawns-beta-neu` | `AZURE_RESOURCE_GROUP` |
| `production` | `perks-and-pawns-production-neu` | `AZURE_PRODUCTION_RESOURCE_GROUP` |

Never share resources across stacks. For an existing beta, keep its `APP_NAME` and resource group to target the same resources.

| Resource | Configuration |
| --- | --- |
| Azure Container Apps | Consumption workload profile; one 0.25 vCPU / 0.5 GiB web replica; external HTTPS ingress; multiple revisions; manual `migrate` and hourly `cleanup` jobs. |
| PostgreSQL Flexible Server | PostgreSQL 16, Burstable `Standard_B1ms`, 32 GiB; delegated subnet and private DNS; TLS required; 7-day point-in-time backups. |
| Container Registry | Basic tier; app pulls with a user-assigned managed identity; admin user disabled. |
| Key Vault | Stores database passwords and optional Discord and feedback secrets; app identity reads secrets. |
| Log Analytics | 30-day retention; 0.3 GB daily cap. |
| Budget and alerts | Optional: $50 USD/month (50% and 80% actual, 100% forecast) and PostgreSQL storage alert, sent to `ALERT_EMAIL`. |

**Production readiness:** The stack does not configure a PostgreSQL delete lock, high availability, geo-redundancy, or long-term backups. Set up deletion protection and verify backup/restore before relying on it for production data.

### Cost assumptions

| Resource | Estimated USD/month |
| --- | ---: |
| PostgreSQL B1ms + 32 GiB | $17 |
| Basic registry | $5 |
| One always-on app replica | $4–14 |
| **Total** | **$26–36** |

Indicative North Europe retail pricing: 730 hours/month and unused Container Apps free grants. Excludes Key Vault calls, additional logs and backup storage, bandwidth, and tax. Active games poll every 1.5 seconds per player (~4,800 requests per two-player game-hour); usage above the free grant is billable. Verify subscription rates and quotas. Budget alerts do not cap spend.

## One-time setup

Install `mise`, `uv`, Azure CLI, and GitHub CLI. The Azure user must be able to create Entra apps, register providers, and assign subscription-wide roles. The GitHub user needs repository administration access.

```sh
az login
gh auth login
mise run bootstrap -- --environment beta
mise run bootstrap -- --environment production
```

Run once per environment. `mise run bootstrap` defaults to beta; `mise run bootstrap-beta` is an alias. The task confirms the target and grants, prompts securely for missing database passwords, and checks existing environment protections without overwriting them. It preserves existing secrets and conflicting variables. Provider registration may take several minutes.

| Bootstrap input | When to use |
| --- | --- |
| `--subscription`, `--repo` | Override the active Azure CLI subscription or the `origin` repository. |
| `--reviewer <github-username>` | Set the required deployment reviewer without the prompt. |
| `--allow-unreviewed` | Explicitly opt out if your plan does not support required reviewers; restrict write access first. Equivalent to choosing `unreviewed` at the prompt. |
| `--yes` | Confirm subscription-wide grants without the prompt. |
| `--resource-group`, `--app-registration-name` | Override generated names. |
| `--client-id <AZURE_CLIENT_ID>` | Resume after creating the Entra app or repair matching legacy name-only OIDC subjects after confirmation. Use the same environment. |

Get an existing ID with `gh variable get AZURE_CLIENT_ID --env beta` (or `--env production`). Bootstrap reads the repository's subject format, including immutable owner/repo IDs when enabled. Other credential drift and custom OIDC subject templates require manual review. Run `mise run bootstrap -- --help` for all inputs.

### Manual setup

1. Select the subscription and register providers. The stack creates the resource group.

   ```sh
   az account set --subscription <subscription-id>
   for ns in Microsoft.App Microsoft.ContainerRegistry Microsoft.DBforPostgreSQL Microsoft.KeyVault Microsoft.ManagedIdentity Microsoft.Network Microsoft.OperationalInsights Microsoft.Insights Microsoft.Consumption; do
     az provider register -n "$ns"
   done
   ```

2. Create an Entra app or user-assigned identity per environment. Append `:environment:beta` or `:environment:production` to the exact subject prefix from `gh api repos/<owner>/<repo>/actions/oidc/customization/sub --jq .sub_claim_prefix`. For a custom template, match the actual token claims. Bootstrap also maintains a `:ref:refs/heads/main` credential for older workflows.
3. Grant the deploy identity **Contributor**, **Role Based Access Control Administrator**, and **AcrPush** at subscription scope so it can create the stack and resource group. Bicep grants **AcrPull** and **Key Vault Secrets User** to the app identity.
4. Create the `beta` and `production` GitHub environments. Restrict deployment to `main`, configure required reviewers where supported, and set the inputs below. Without reviewers, anyone who can run the release on `main` can deploy; restrict write access.

### GitHub environment inputs

Configure the [Deploy workflow](../.github/workflows/deploy-beta.yml) inputs under **Settings > Environments > beta** or **production**. Use **Environment variables** or **Environment secrets** as indicated. Environment values take precedence over repository values with the same name; production never uses the beta resource group variable.

| Name | Store as | Required? | Description |
| --- | --- | --- | --- |
| `AZURE_CLIENT_ID` | Variable | Both environments | Client ID of the Entra app or managed identity with the environment's federated OIDC credential. No Azure client secret is needed. |
| `AZURE_TENANT_ID` | Variable | Both environments | Entra tenant ID for the deployment identity. |
| `AZURE_SUBSCRIPTION_ID` | Variable | Both environments | Azure subscription ID where the deployment stack runs. |
| `AZURE_RESOURCE_GROUP` | Variable | Beta only | Name of the beta resource group the stack creates or reuses. |
| `AZURE_PRODUCTION_RESOURCE_GROUP` | Variable | Production only | Name of the production resource group the stack creates or reuses. Do not target the beta resource group. |
| `POSTGRES_ADMIN_PASSWORD` | Secret | Both environments | Strong, unique password for the PostgreSQL server administrator used by the migration job. |
| `APP_DB_PASSWORD` | Secret | Both environments | Separate strong password for the restricted PostgreSQL role `game_app` used by the app and cleanup job. |
| `APP_NAME` | Variable | Optional | Resource naming base. Defaults to `perks-and-pawns`; keep the configured value for an existing deployment. |
| `ALERT_EMAIL` | Variable | Optional | Email address for budget and PostgreSQL storage alerts. Unset disables both. |
| `CUSTOM_DOMAIN` | Variable | Optional, beta only | Public hostname without a scheme or path (e.g. `beta.example.com`). The workflow finds a matching managed certificate in beta's Container Apps environment when no certificate ID is set. |
| `CUSTOM_DOMAIN_CERTIFICATE_ID` | Variable | Optional, beta only | Full Azure resource ID of a certificate covering `CUSTOM_DOMAIN`, in beta's Container Apps environment. Omit to use a matching managed certificate already in the environment. |
| `PRODUCTION_CUSTOM_DOMAIN` | Variable | Optional, production only | Public hostname without a scheme or path (e.g. `play.example.com`). The workflow finds a matching managed certificate in production's Container Apps environment when no certificate ID is set. |
| `PRODUCTION_CUSTOM_DOMAIN_CERTIFICATE_ID` | Variable | Optional, production only | Full Azure resource ID of a certificate covering `PRODUCTION_CUSTOM_DOMAIN`, in production's Container Apps environment. Omit to use a matching managed certificate already in the environment. |
| `DISCORD_CLIENT_ID` | Variable | Optional | Application ID from the Discord Developer Portal. Set with `DISCORD_CLIENT_SECRET` to enable sign-in. |
| `DISCORD_PUBLIC_KEY` | Variable | Optional | Public key from the same Discord application. With sign-in enabled, turns on the `/challenge` command. Set the app's **Interactions Endpoint URL** to `https://<public address>/api/discord/interactions` after deploying, then run `npm run discord:register` once with the Discord ID and secret. |
| `DISCORD_CLIENT_SECRET` | Secret | Optional | Client secret from the same Discord application. Leave both Discord inputs unset to disable sign-in. |
| `FEEDBACK_ADMIN_PASSWORD` | Secret | Optional | Strong, unique password for the `feedback` user at `/feedback` and `/statistics`. Unset disables access to both views, except under `npm run dev`, where both open without a password to requests from the same machine. |

### Custom domain

1. Deploy once without a custom domain.
2. [Configure DNS and a certificate](https://learn.microsoft.com/azure/container-apps/custom-domains-certificates) in the same Container Apps environment. You can use a free managed certificate or upload your own; provision and renew certificates separately from the stack.
3. Set the environment's custom domain and redeploy. The workflow finds a matching managed certificate by hostname, or you can set the optional certificate ID for a bring-your-own certificate. Bootstrap supports `--custom-domain <hostname>` without a certificate ID; pass `--custom-domain-certificate-id <certificate-resource-id>` only when you want to specify one explicitly.

The template manages bindings, uses SNI, and smoke-checks the custom HTTPS hostname. To remove a domain, clear the domain variable and any certificate ID variable, then redeploy. An empty domain also removes bindings created outside the template.

### Discord sign-in

1. Create an app in the [Discord Developer Portal](https://discord.com/developers/applications). Under **OAuth2 > Redirects**, register `https://<host>/api/auth/discord/callback` for each environment. Use its custom domain or the Container Apps hostname printed in the deploy summary. One Discord app can serve both environments.
2. Set the Discord inputs and run **Deploy**. The template stores the secret in Key Vault as `discord-client-secret`. It always sets `PUBLIC_URL` from the public hostname, which also makes the link-preview (Open Graph) URLs absolute.
3. Register the new callback before changing domains. For secret rotation, see [Operations](#operations).

Sign-in requests only `openid`. HTTPS session cookies are `Secure`, `HttpOnly`, `SameSite=Lax`, and use the `__Host-` prefix.

## Releases

Run [**Deploy**](../.github/workflows/deploy-beta.yml) from Actions on `main`, targeting `beta` or `production`. With required reviewers, approve preview first and review its output before approving deployment.

```mermaid
flowchart TD
    A[Preview foundation what-if] --> B{Managed registry exists?}
    B -->|No| L[Deploy foundation]
    B -->|Yes| C[Build and push image by digest]
    L --> C
    C --> D[Update jobs and run migrations]
    D --> E{First release?}
    E -->|Yes| F[Create app]
    E -->|No| G[Create candidate revision with no traffic]
    G --> H{Candidate smoke checks pass?}
    H -->|Yes| I[Route all traffic to candidate]
    H -->|No| J[Fail release and keep previous traffic]
    F --> K[Smoke-check public endpoint]
    I --> K
```

| Phase | Notes |
| --- | --- |
| Preview | No changes. Uses placeholder secrets; excludes stack detachments, image, and workload phases. |
| Registry and foundation | Reuse the registry managed by the selected environment's stack. If the group or registry is absent, deploy the foundation first. An ambiguous, unmanaged, or unreadable registry fails the release rather than guessing. During bootstrap, `detachAll` and no deny assignments mean existing app/jobs may be temporarily unmanaged, not deleted. |
| Stack reconciliation | Every release updates the complete stack, including network, database, registry, Key Vault, Container Apps configuration, and supplied secrets. The current app image remains in place until migrations and promotion. `detachAll` and no deny assignments apply; if interrupted, inspect the stack and rerun the release. |
| Migration | Jobs use the new image; the current web revision keeps serving. `migrate` runs inside the virtual network as database administrator and creates or updates `game_app`. Migrations must be backward compatible; rollback does not reverse them. |
| Promotion | Smoke-check `/readyz` and `/` against the new revision before shifting traffic. First release creates the app after migration and has no previous revision. |

## Operations

| Task | Action |
| --- | --- |
| Roll back traffic | Find the previous revision in the workflow summary or run `az containerapp revision list -g <rg> -n ca-<appName> -o table`. Set traffic with `az containerapp ingress traffic set -g <rg> -n ca-<appName> --revision-weight <previous-revision>=100`. |
| Inspect logs | Query `ContainerAppConsoleLogs_CL` in Log Analytics. The server does not log seat tokens, invite URLs, or board state. |
| Rotate database passwords | Update the GitHub secrets and deploy. Bicep changes the administrator password; `migrate` resets the runtime password. Restart the app revision (`az containerapp revision restart`) to reload the Key Vault secret. |
| Rotate Discord secret | Generate the new secret in the Discord portal, update the GitHub secret, deploy, and restart the app revision. |
| Review feedback | Set or rotate the secret and deploy. Sign in at `/feedback` over HTTPS; submissions appear oldest first and discarding is permanent. |
| Review power-up balance | Open `/statistics` directly over HTTPS and sign in with the same credentials as `/feedback`. Use completion-period filters to compare bans, two-card choices, and outcomes in completed online games, including guest games. |
| Check cleanup | Hourly job removes inactive unfinished games, expired seats for finished games, expired sessions, and unclaimed accounts. See [retention](gameplay.md#retention). Finished games and events remain. |
| Scale | Keep one replica until load is measured. Games can span replicas; room-creation limits are per replica. |

## Backups and restore

| Task | Action |
| --- | --- |
| Point-in-time restore | Default window: 7 days, configurable up to 35. Use `az postgres flexible-server restore -g <rg> -n <new-server> --source-server <server> --restore-time <UTC-time>`. Verify the new server before switching; never restore over the live server. |
| Export finished games | From within the virtual network, run `pg_dump --table=games --table=game_events` (for example from a one-off Container Apps job). Export periodically if history must outlive the database, and before decommissioning. |
| Prevent deletion | Add a server delete lock separately; the stack does not remove an existing lock. Indefinite live history is not an indefinite backup. |

### Legacy Sweden Central beta

The initial Sweden Central stack could not provision Burstable PostgreSQL. Resource groups cannot change region; registry and vault names can remain reserved after deletion. The replacement uses `rg-perks-and-pawns-beta-neu` and `perks-and-pawns-beta-neu`.

If the old `perks-and-pawns-beta` stack and `rg-perks-and-pawns-beta` group still exist, verify they contain no database or game data before removing them with `az stack sub delete --name perks-and-pawns-beta --action-on-unmanage deleteAll`. Key Vault retains a deleted vault for 30 days.

## Database schema

| Table | Stores |
| --- | --- |
| `games` | Versioned JSON snapshot, revision, status, and result. |
| `game_events` | Ordered event history: creation, join, setup, bans, power offers and activations, moves, result. |
| `game_seats` | SHA-256 seat-token digest, last use, and owning account (`user_id`). |
| `game_players` | Seat owners for profile history; retained after seat access expires. |
| `users` | Account ID, case-insensitively unique username, avatar piece (default pawn), creation time, rating, peak rating, and rated-game count. |
| `user_identities` | Provider and opaque subject, linked to the account. No profile attributes or provider tokens. |
| `user_sessions` | SHA-256 session-token digest and expiry. |
| `rating_history` | One row per player per rated game. |
| `feedback` | Message and timestamp. App role can insert, read, and delete; game cleanup does not remove it. |

Each accepted action locks the game row and commits the snapshot and events together. Account deletion removes identities, sessions, rating history, and game links but keeps the games. Deleting a game removes its links.
