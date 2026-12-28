// Azure Container Apps + Azure Database for PostgreSQL Flexible Server (private access) in one resource group.
// Deploy twice on first setup: deployWorkloads=false creates the foundation (including the registry), then push an image and deploy with deployWorkloads=true.
targetScope = 'resourceGroup'

@description('Lowercase name used to derive resource names.')
@minLength(3)
@maxLength(20)
param appName string = 'perks-and-pawns'

@allowed(['beta', 'production'])
param environmentName string = 'beta'

@description('Optional custom hostname; requires a certificate in the Container Apps environment and validated DNS.')
param customDomain string = ''

@description('Resource ID of the certificate for customDomain.')
param customDomainCertificateId string = ''

param location string = 'northeurope'

@description('Create the container app and jobs. Requires image.')
param deployWorkloads bool = true

@description('Create the web app. The first release sets this to false until migrations have run.')
param deployApp bool = true

@description('Image for the migration and cleanup jobs, e.g. myacr.azurecr.io/perks-and-pawns@sha256:...')
param image string = ''

@description('Image for the web app. The release workflow passes the currently serving image so infrastructure changes do not roll out code; defaults to image.')
param appImage string = ''

param postgresAdminLogin string = 'pgadmin'

@secure()
param postgresAdminPassword string

@description('Least-privilege runtime role created by the migration job.')
param appDbUser string = 'game_app'

@secure()
param appDbPassword string

@secure()
@description('Password for the feedback review page. Empty disables review.')
param feedbackAdminPassword string = ''

param postgresSku string = 'Standard_B1ms'
param postgresStorageGb int = 32

@description('Email for budget and storage alerts. Leave empty to skip alerts and the budget.')
param alertEmail string = ''

param monthlyBudgetUsd int = 50

@description('First day of the current month (yyyy-MM-01). Required when alertEmail is set.')
param budgetStartDate string = ''

@description('Discord application client ID. Discord sign-in is enabled only when this and discordClientSecret are both set. The redirect URI is https://<customDomain or Container Apps address>/api/auth/discord/callback.')
param discordClientId string = ''

@description('Discord application public key (hex). With Discord sign-in, enables the /challenge command; set the interactions endpoint URL to https://<customDomain or Container Apps address>/api/discord/interactions.')
param discordPublicKey string = ''

@secure()
param discordClientSecret string = ''

var suffix = uniqueString(resourceGroup().id)
var compact = replace(appName, '-', '')
var databaseName = 'game'
var webImage = empty(appImage) ? image : appImage
var discordEnabled = !empty(discordClientId) && !empty(discordClientSecret)
var appPublicUrl = 'https://${empty(customDomain) ? 'ca-${appName}.${environment.properties.defaultDomain}' : customDomain}'
var tags = { app: appName, environment: environmentName }
var roles = {
  acrPull: '7f951dda-4ed3-4680-a7ca-43fe172d538d'
  keyVaultSecretsUser: '4633458b-17de-408a-b874-0445c86b69e6'
}

resource vnet 'Microsoft.Network/virtualNetworks@2024-05-01' = {
  name: 'vnet-${appName}'
  location: location
  tags: tags
  properties: {
    addressSpace: { addressPrefixes: ['10.40.0.0/16'] }
    subnets: [
      {
        name: 'apps'
        properties: {
          addressPrefix: '10.40.0.0/23'
          delegations: [{ name: 'apps', properties: { serviceName: 'Microsoft.App/environments' } }]
        }
      }
      {
        name: 'postgres'
        properties: {
          addressPrefix: '10.40.2.0/28'
          delegations: [{ name: 'postgres', properties: { serviceName: 'Microsoft.DBforPostgreSQL/flexibleServers' } }]
        }
      }
    ]
  }
}

resource postgresDns 'Microsoft.Network/privateDnsZones@2024-06-01' = {
  name: '${appName}-${suffix}.private.postgres.database.azure.com'
  location: 'global'
  tags: tags
}

resource postgresDnsLink 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2024-06-01' = {
  parent: postgresDns
  name: 'vnet'
  location: 'global'
  properties: { registrationEnabled: false, virtualNetwork: { id: vnet.id } }
}

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: 'log-${appName}-${suffix}'
  location: location
  tags: tags
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
    workspaceCapping: { dailyQuotaGb: json('0.3') }
  }
}

resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' = {
  name: 'acr${take(compact, 14)}${take(suffix, 8)}'
  location: location
  tags: tags
  sku: { name: 'Basic' }
  properties: { adminUserEnabled: false }
}

resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'id-${appName}'
  location: location
  tags: tags
}

resource vault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: 'kv${take(compact, 12)}${take(suffix, 8)}'
  location: location
  tags: tags
  properties: {
    tenantId: subscription().tenantId
    sku: { family: 'A', name: 'standard' }
    enableRbacAuthorization: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 30
  }
}

resource adminPasswordSecret 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: vault
  name: 'pg-admin-password'
  properties: { value: postgresAdminPassword }
}

resource appPasswordSecret 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: vault
  name: 'pg-app-password'
  properties: { value: appDbPassword }
}

resource feedbackPasswordSecret 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = if (!empty(feedbackAdminPassword)) {
  parent: vault
  name: 'feedback-admin-password'
  properties: { value: feedbackAdminPassword }
}

resource discordSecret 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = if (discordEnabled) {
  parent: vault
  name: 'discord-client-secret'
  properties: { value: discordClientSecret }
}

resource acrPull 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: registry
  name: guid(registry.id, identity.id, roles.acrPull)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.acrPull)
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

resource secretsUser 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: vault
  name: guid(vault.id, identity.id, roles.keyVaultSecretsUser)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.keyVaultSecretsUser)
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: 'psql-${appName}-${suffix}'
  location: location
  tags: tags
  sku: { name: postgresSku, tier: 'Burstable' }
  properties: {
    version: '16'
    administratorLogin: postgresAdminLogin
    administratorLoginPassword: postgresAdminPassword
    authConfig: { passwordAuth: 'Enabled', activeDirectoryAuth: 'Disabled' }
    storage: { storageSizeGB: postgresStorageGb, autoGrow: 'Disabled' }
    backup: { backupRetentionDays: 7, geoRedundantBackup: 'Disabled' }
    highAvailability: { mode: 'Disabled' }
    network: {
      delegatedSubnetResourceId: vnet.properties.subnets[1].id
      privateDnsZoneArmResourceId: postgresDns.id
      publicNetworkAccess: 'Disabled'
    }
  }
  dependsOn: [postgresDnsLink]
}

resource database 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2024-08-01' = {
  parent: postgres
  name: databaseName
  properties: { charset: 'UTF8', collation: 'en_US.utf8' }
}

resource requireTls 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2024-08-01' = {
  parent: postgres
  name: 'require_secure_transport'
  properties: { value: 'on', source: 'user-override' }
  dependsOn: [database]
}

resource environment 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: 'cae-${appName}'
  location: location
  tags: tags
  properties: {
    workloadProfiles: [{ name: 'Consumption', workloadProfileType: 'Consumption' }]
    vnetConfiguration: { infrastructureSubnetId: vnet.properties.subnets[0].id, internal: false }
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: { customerId: logs.properties.customerId, sharedKey: logs.listKeys().primarySharedKey }
    }
  }
}

var registries = [{ server: registry.properties.loginServer, identity: identity.id }]
var dbEnv = [
  { name: 'PGHOST', value: postgres.properties.fullyQualifiedDomainName }
  { name: 'PGDATABASE', value: databaseName }
  { name: 'PGPORT', value: '5432' }
  { name: 'DATABASE_SSL', value: 'verify' }
]
var appSecret = { name: 'pg-app-password', keyVaultUrl: appPasswordSecret.properties.secretUri, identity: identity.id }
var adminSecret = { name: 'pg-admin-password', keyVaultUrl: adminPasswordSecret.properties.secretUri, identity: identity.id }
var webSecrets = concat(
  [appSecret],
  empty(feedbackAdminPassword) ? [] : [{ name: 'feedback-admin-password', keyVaultUrl: feedbackPasswordSecret!.properties.secretUri, identity: identity.id }],
  discordEnabled ? [{ name: 'discord-client-secret', keyVaultUrl: discordSecret!.properties.secretUri, identity: identity.id }] : []
)
var feedbackEnv = empty(feedbackAdminPassword) ? [] : [{ name: 'FEEDBACK_ADMIN_PASSWORD', secretRef: 'feedback-admin-password' }]
var signInEnv = discordEnabled ? [
  { name: 'DISCORD_CLIENT_ID', value: discordClientId }
  { name: 'DISCORD_CLIENT_SECRET', secretRef: 'discord-client-secret' }
] : []
var challengeEnv = discordEnabled && !empty(discordPublicKey) ? [{ name: 'DISCORD_PUBLIC_KEY', value: discordPublicKey }] : []
var userIdentity = { type: 'UserAssigned', userAssignedIdentities: { '${identity.id}': {} } }

resource app 'Microsoft.App/containerApps@2024-03-01' = if (deployWorkloads && deployApp) {
  name: 'ca-${appName}'
  location: location
  tags: tags
  identity: userIdentity
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Multiple'
      maxInactiveRevisions: 5
      ingress: {
        external: true
        targetPort: 3000
        transport: 'auto'
        allowInsecure: false
        customDomains: empty(customDomain) ? [] : [
          {
            name: customDomain
            bindingType: 'SniEnabled'
            certificateId: customDomainCertificateId
          }
        ]
        traffic: [{ latestRevision: true, weight: 100 }]
      }
      registries: registries
      secrets: webSecrets
    }
    template: {
      containers: [
        {
          name: 'web'
          image: webImage
          resources: { cpu: json('0.25'), memory: '0.5Gi' }
          env: concat(dbEnv, [
            { name: 'PGUSER', value: appDbUser }
            { name: 'PGPASSWORD', secretRef: 'pg-app-password' }
            { name: 'DB_POOL_MAX', value: '8' }
            { name: 'TRUST_PROXY', value: 'true' }
            { name: 'PUBLIC_URL', value: appPublicUrl }
          ], feedbackEnv, signInEnv, challengeEnv)
          probes: [
            { type: 'Liveness', httpGet: { path: '/healthz', port: 3000 }, periodSeconds: 15, failureThreshold: 3 }
            { type: 'Readiness', httpGet: { path: '/readyz', port: 3000 }, periodSeconds: 10, timeoutSeconds: 5, failureThreshold: 3 }
            { type: 'Startup', httpGet: { path: '/healthz', port: 3000 }, periodSeconds: 3, failureThreshold: 20 }
          ]
        }
      ]
      // One warm replica: games live in PostgreSQL, but rate limits are per replica and scale-out is not yet load-tested.
      scale: { minReplicas: 1, maxReplicas: 1 }
    }
  }
  dependsOn: [acrPull, secretsUser, requireTls]
}

resource migrateJob 'Microsoft.App/jobs@2024-03-01' = if (deployWorkloads) {
  name: 'job-${take(appName, 14)}-migrate'
  location: location
  tags: tags
  identity: userIdentity
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      triggerType: 'Manual'
      replicaTimeout: 600
      replicaRetryLimit: 0
      manualTriggerConfig: { parallelism: 1, replicaCompletionCount: 1 }
      registries: registries
      secrets: [appSecret, adminSecret]
    }
    template: {
      containers: [
        {
          name: 'migrate'
          image: image
          command: ['node', 'dist-server/cli.mjs', 'migrate']
          resources: { cpu: json('0.25'), memory: '0.5Gi' }
          env: concat(dbEnv, [
            { name: 'PGUSER', value: postgresAdminLogin }
            { name: 'PGPASSWORD', secretRef: 'pg-admin-password' }
            { name: 'APP_DB_USER', value: appDbUser }
            { name: 'APP_DB_PASSWORD', secretRef: 'pg-app-password' }
          ])
        }
      ]
    }
  }
  dependsOn: [acrPull, secretsUser, requireTls]
}

resource cleanupJob 'Microsoft.App/jobs@2024-03-01' = if (deployWorkloads) {
  name: 'job-${take(appName, 14)}-cleanup'
  location: location
  tags: tags
  identity: userIdentity
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      triggerType: 'Schedule'
      replicaTimeout: 300
      replicaRetryLimit: 1
      scheduleTriggerConfig: { cronExpression: '17 * * * *', parallelism: 1, replicaCompletionCount: 1 }
      registries: registries
      secrets: [appSecret]
    }
    template: {
      containers: [
        {
          name: 'cleanup'
          image: image
          command: ['node', 'dist-server/cli.mjs', 'cleanup']
          resources: { cpu: json('0.25'), memory: '0.5Gi' }
          env: concat(dbEnv, [
            { name: 'PGUSER', value: appDbUser }
            { name: 'PGPASSWORD', secretRef: 'pg-app-password' }
          ])
        }
      ]
    }
  }
  dependsOn: [acrPull, secretsUser, requireTls]
}

resource alerts 'Microsoft.Insights/actionGroups@2023-01-01' = if (!empty(alertEmail)) {
  name: 'ag-${appName}'
  location: 'global'
  tags: tags
  properties: {
    groupShortName: take(compact, 12)
    enabled: true
    emailReceivers: [{ name: 'owner', emailAddress: alertEmail, useCommonAlertSchema: true }]
  }
}

resource storageAlert 'Microsoft.Insights/metricAlerts@2018-03-01' = if (!empty(alertEmail)) {
  name: 'postgres-storage-high'
  location: 'global'
  tags: tags
  properties: {
    description: 'Retained game history is filling PostgreSQL storage.'
    severity: 2
    enabled: true
    scopes: [postgres.id]
    evaluationFrequency: 'PT1H'
    windowSize: 'PT1H'
    criteria: {
      'odata.type': 'Microsoft.Azure.Monitor.SingleResourceMultipleMetricCriteria'
      allOf: [{ name: 'storage', criterionType: 'StaticThresholdCriterion', metricName: 'storage_percent', operator: 'GreaterThan', threshold: 75, timeAggregation: 'Maximum' }]
    }
    actions: [{ actionGroupId: alerts.id }]
  }
}

resource budget 'Microsoft.Consumption/budgets@2023-11-01' = if (!empty(alertEmail) && !empty(budgetStartDate)) {
  name: 'budget-${appName}'
  properties: {
    category: 'Cost'
    amount: monthlyBudgetUsd
    timeGrain: 'Monthly'
    timePeriod: { startDate: budgetStartDate }
    notifications: {
      actual50: { enabled: true, operator: 'GreaterThan', threshold: 50, contactEmails: [alertEmail], thresholdType: 'Actual' }
      actual80: { enabled: true, operator: 'GreaterThan', threshold: 80, contactEmails: [alertEmail], thresholdType: 'Actual' }
      forecast100: { enabled: true, operator: 'GreaterThan', threshold: 100, contactEmails: [alertEmail], thresholdType: 'Forecasted' }
    }
  }
}

output registryLoginServer string = registry.properties.loginServer
output registryName string = registry.name
output containerAppName string = 'ca-${appName}'
output migrateJobName string = 'job-${take(appName, 14)}-migrate'
output environmentDomain string = environment.properties.defaultDomain
output postgresServerName string = postgres.name
output appUrl string = deployWorkloads && deployApp ? 'https://${app!.properties.configuration.ingress.fqdn}' : ''
