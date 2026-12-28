#!/usr/bin/env bash
set -euo pipefail

if [ -z "$CUSTOM_DOMAIN" ] || [ -n "$CUSTOM_DOMAIN_CERTIFICATE_ID" ]; then
  exit 0
fi

environment_name="cae-$APP_NAME"
arm_endpoint=$(az cloud show --query endpoints.resourceManager -o tsv)
arm_endpoint=${arm_endpoint%/}
url="$arm_endpoint/subscriptions/{subscriptionId}/resourceGroups/$RESOURCE_GROUP/providers/Microsoft.App/managedEnvironments/$environment_name/managedCertificates?api-version=2024-03-01"
certificate_ids=''
while [ -n "$url" ]; do
  page=$(az rest --method get --url "$url" --output json)
  matches=$(jq -r --arg domain "$CUSTOM_DOMAIN" '
    if (.value | type) != "array" then error("Invalid managed certificate response") else .value end |
    [.[] | select(((.properties.subjectName // "") | ascii_downcase | sub("^cn="; "")) == ($domain | ascii_downcase)) |
      .id | select(type == "string" and length > 0)] | .[]' <<<"$page")
  certificate_ids=$(printf '%s\n%s\n' "$certificate_ids" "$matches" | sed '/^$/d' | sort -u)
  url=$(jq -r '.nextLink // empty' <<<"$page")
  if [ -n "$url" ]; then
    case "$url" in
      "$arm_endpoint"/*) ;;
      *) echo "::error::Unexpected managed certificate pagination URL."; exit 1 ;;
    esac
  fi
done

if [ -z "$certificate_ids" ]; then
  echo "::error::No managed certificate for $CUSTOM_DOMAIN was found in $environment_name. Provision one, or set CUSTOM_DOMAIN_CERTIFICATE_ID."
  exit 1
fi
if [ "$(printf '%s\n' "$certificate_ids" | wc -l | tr -d ' ')" -ne 1 ]; then
  echo "::error::Multiple managed certificates for $CUSTOM_DOMAIN were found in $environment_name. Set CUSTOM_DOMAIN_CERTIFICATE_ID to choose one."
  exit 1
fi
echo "CUSTOM_DOMAIN_CERTIFICATE_ID=$certificate_ids" >> "$GITHUB_ENV"
