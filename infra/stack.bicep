targetScope = 'subscription'

@description('Resource group containing the beta resources.')
param resourceGroupName string

param location string = 'northeurope'
param appName string = 'perks-and-pawns'
param deployWorkloads bool = true
param deployApp bool = true
param image string = ''
param appImage string = ''
param alertEmail string = ''
param budgetStartDate string = ''
param discordClientId string = ''
param publicUrl string = ''

@secure()
param postgresAdminPassword string

@secure()
param appDbPassword string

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
    deployWorkloads: deployWorkloads
    deployApp: deployApp
    image: image
    appImage: appImage
    postgresAdminPassword: postgresAdminPassword
    appDbPassword: appDbPassword
    alertEmail: alertEmail
    budgetStartDate: budgetStartDate
    discordClientId: discordClientId
    discordClientSecret: discordClientSecret
    publicUrl: publicUrl
  }
}

output registryName string = beta.outputs.registryName
output registryLoginServer string = beta.outputs.registryLoginServer
output migrateJobName string = beta.outputs.migrateJobName
output environmentDomain string = beta.outputs.environmentDomain
