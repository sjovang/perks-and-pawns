targetScope = 'subscription'

@description('Resource group containing the environment resources.')
param resourceGroupName string

param location string = 'northeurope'
param appName string = 'perks-and-pawns'
param environmentName string = 'beta'
param customDomain string = ''
param customDomainCertificateId string = ''
param deployWorkloads bool = true
param deployApp bool = true
param image string = ''
param appImage string = ''
param alertEmail string = ''
param budgetStartDate string = ''
param discordClientId string = ''
param discordPublicKey string = ''

@secure()
param postgresAdminPassword string

@secure()
param appDbPassword string

@secure()
param feedbackAdminPassword string = ''

@secure()
param discordClientSecret string = ''

resource betaResourceGroup 'Microsoft.Resources/resourceGroups@2024-03-01' = {
  name: resourceGroupName
  location: location
}

module beta 'main.bicep' = {
  name: 'beta-resources'
  scope: betaResourceGroup
  params: {
    location: location
    appName: appName
    environmentName: environmentName
    customDomain: customDomain
    customDomainCertificateId: customDomainCertificateId
    deployWorkloads: deployWorkloads
    deployApp: deployApp
    image: image
    appImage: appImage
    postgresAdminPassword: postgresAdminPassword
    appDbPassword: appDbPassword
    feedbackAdminPassword: feedbackAdminPassword
    alertEmail: alertEmail
    budgetStartDate: budgetStartDate
    discordClientId: discordClientId
    discordPublicKey: discordPublicKey
    discordClientSecret: discordClientSecret
  }
}

output registryName string = beta.outputs.registryName
output registryLoginServer string = beta.outputs.registryLoginServer
output migrateJobName string = beta.outputs.migrateJobName
output environmentDomain string = beta.outputs.environmentDomain
