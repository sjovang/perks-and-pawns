#!/usr/bin/env bash
set -euo pipefail

exists=$(az group exists --name "$RESOURCE_GROUP" -o json)
case "$exists" in
  false)
    echo "bootstrap=true" >> "$GITHUB_OUTPUT"
    exit 0
    ;;
  true) ;;
  *) echo "::error::Invalid resource group lookup result." >&2; exit 1 ;;
esac

stacks=$(az stack sub list --query '[].name' -o json)
stack_count=$(jq -er --arg name "$STACK_NAME" '
  if type == "array" and all(.[]; type == "string")
  then [ .[] | select(ascii_downcase == ($name | ascii_downcase)) ] | length
  else error("Invalid deployment stack list") end
' <<<"$stacks")
[ "$stack_count" -le 1 ] || { echo "::error::Ambiguous deployment stack." >&2; exit 1; }

registries=$(az acr list --resource-group "$RESOURCE_GROUP" -o json)
jq -e --arg subscription "$AZURE_SUBSCRIPTION_ID" --arg group "$RESOURCE_GROUP" '
  type == "array" and all(.[];
    type == "object" and
    (.name | type == "string" and test("^[a-zA-Z0-9]+$")) and
    (.loginServer | type == "string" and test("^[a-zA-Z0-9.-]+$")) and
    ((.id | ascii_downcase) ==
      ("/subscriptions/" + $subscription + "/resourceGroups/" + $group +
       "/providers/Microsoft.ContainerRegistry/registries/" + .name | ascii_downcase))
  )
' <<<"$registries" >/dev/null

if [ "$stack_count" -eq 0 ]; then
  managed='[]'
else
  managed=$(az stack sub show --name "$STACK_NAME" --query resources -o json)
  jq -e 'type == "array" and all(.[]; type == "object" and (.id | type == "string"))' <<<"$managed" >/dev/null
fi

prefix="acr${APP_NAME//-/}"
prefix="${prefix:0:17}"
matches=$(jq -cn \
  --arg subscription "$AZURE_SUBSCRIPTION_ID" \
  --arg group "$RESOURCE_GROUP" \
  --arg prefix "$prefix" \
  --argjson managed "$managed" \
  --argjson registries "$registries" '
    [ $managed[].id | ascii_downcase ] as $ids |
    [ $registries[] |
      select((.id | ascii_downcase) as $id | $ids | index($id)) |
      select((.id | ascii_downcase | startswith(
        ("/subscriptions/" + $subscription + "/resourceGroups/" + $group +
         "/providers/Microsoft.ContainerRegistry/registries/") | ascii_downcase))) |
      select((.name | type == "string") and
             (.name | ascii_downcase | startswith($prefix | ascii_downcase)))
    ]
  ')
count=$(jq 'length' <<<"$matches")
if [ "$count" -gt 1 ]; then
  echo "::error::Multiple managed registries match the deployment target." >&2
  exit 1
fi
if [ "$count" -eq 0 ]; then
  # Never take over an existing similarly named registry whose ownership is unclear.
  conflicts=$(jq --arg prefix "$prefix" '[.[] | select((.name | type == "string") and (.name | ascii_downcase | startswith($prefix | ascii_downcase)))] | length' <<<"$registries")
  if [ "$conflicts" -ne 0 ]; then
    echo "::error::A matching registry exists but is not managed by the selected stack." >&2
    exit 1
  fi
  echo "bootstrap=true" >> "$GITHUB_OUTPUT"
  exit 0
fi

registry=$(jq -er '.[0].name | select(test("^[a-zA-Z0-9]+$"))' <<<"$matches")
login_server=$(jq -er '.[0].loginServer | select(type == "string" and test("^[a-zA-Z0-9.-]+$"))' <<<"$matches")
echo "bootstrap=false" >> "$GITHUB_OUTPUT"
echo "registry=$registry" >> "$GITHUB_OUTPUT"
echo "login_server=$login_server" >> "$GITHUB_OUTPUT"
