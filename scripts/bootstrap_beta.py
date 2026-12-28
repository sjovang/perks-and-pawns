#!/usr/bin/env python3
"""Configure Azure and GitHub prerequisites for a deployment environment."""

import argparse
import getpass
import json
import re
import string
import subprocess
import sys
from uuid import UUID
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

ISSUER = "https://token.actions.githubusercontent.com"
AUDIENCE = "api://AzureADTokenExchange"
ROLES = ("Contributor", "Role Based Access Control Administrator", "AcrPush")
PROVIDERS = (
    "Microsoft.App", "Microsoft.ContainerRegistry", "Microsoft.DBforPostgreSQL",
    "Microsoft.KeyVault", "Microsoft.ManagedIdentity", "Microsoft.Network",
    "Microsoft.OperationalInsights", "Microsoft.Insights", "Microsoft.Consumption",
)


class Inputs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    subscription: UUID
    repo: str = Field(pattern=r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
    environment: Literal["beta", "production"] = "beta"
    resource_group: str = Field(min_length=1, max_length=90, pattern=r"^[A-Za-z0-9_.()\-]+$")
    app_registration_name: str = Field(min_length=1, max_length=120)
    custom_domain: str | None = None
    custom_domain_certificate_id: str | None = None
    client_id: UUID | None = None
    reviewer: str | None = Field(default=None, pattern=r"^[A-Za-z0-9-]+$")
    allow_unreviewed: bool = False
    yes: bool = False

    @model_validator(mode="after")
    def check_review_policy(self):
        if bool(self.reviewer) == self.allow_unreviewed:
            raise ValueError("specify either --reviewer or --allow-unreviewed")
        if self.resource_group.endswith("."):
            raise ValueError("resource group name must not end with a period")
        if self.custom_domain_certificate_id and not self.custom_domain:
            raise ValueError("--custom-domain-certificate-id requires --custom-domain")
        return self


class BootstrapError(Exception):
    pass


def command(*args, input_text=None):
    try:
        result = subprocess.run(
            args, input=input_text, text=True, capture_output=True, check=True
        )
    except FileNotFoundError as exc:
        raise BootstrapError(f"Required command not found: {args[0]}") from exc
    except subprocess.CalledProcessError as exc:
        raise BootstrapError(
            f"{args[0]} command failed: {exc.stderr.strip() or 'no error details'}"
        ) from exc
    return result.stdout


def az(*args):
    output = command("az", *args, "--output", "json", "--only-show-errors")
    return json.loads(output) if output.strip() else None


def github(method, path, payload=None):
    args = ["gh", "api", "--method", method, path]
    if payload is not None:
        args += ["--input", "-"]
    output = command(*args, input_text=json.dumps(payload) if payload is not None else None)
    return json.loads(output) if output.strip() else None


def github_pages(path, key):
    pages = json.loads(command("gh", "api", "--paginate", "--slurp", path))
    return [item for page in pages for item in page[key]]


def ensure_environment(config):
    base = f"repos/{config.repo}/environments"
    environment = config.environment
    environments = github_pages(f"{base}?per_page=100", "environments")
    existing = next((e for e in environments if e["name"] == environment), None)
    reviewer_id = github("GET", f"users/{config.reviewer}")["id"] if config.reviewer else None
    if existing is None:
        body = {"deployment_branch_policy": {
            "protected_branches": False, "custom_branch_policies": True
        }}
        if reviewer_id is not None:
            body["reviewers"] = [{"type": "User", "id": reviewer_id}]
        github("PUT", f"{base}/{environment}", body)
        existing = github("GET", f"{base}/{environment}")
        print(f"Created {environment} environment.")

    policy = existing.get("deployment_branch_policy") or {}
    if policy.get("protected_branches") or not policy.get("custom_branch_policies"):
        raise BootstrapError(f"Existing {environment} environment must use custom deployment branch policies; no settings were overwritten.")
    reviewers = [
        reviewer["reviewer"]["id"]
        for rule in existing.get("protection_rules", [])
        if rule.get("type") == "required_reviewers"
        for reviewer in rule.get("reviewers", [])
    ]
    if reviewer_id is not None and reviewer_id not in reviewers:
        raise BootstrapError(f"The {environment} environment does not require the requested reviewer. Configure it in GitHub and retry.")
    if reviewer_id is None and not reviewers:
        print(f"Warning: {environment} deployment has no required reviewer.", file=sys.stderr)

    branches = github_pages(
        f"{base}/{environment}/deployment-branch-policies?per_page=100", "branch_policies"
    )
    if any(item["name"] != "main" or item.get("type", "branch") != "branch" for item in branches):
        raise BootstrapError(f"The {environment} environment has other deployment branch policies; inspect them before retrying.")
    if not branches:
        github("POST", f"{base}/{environment}/deployment-branch-policies", {"name": "main", "type": "branch"})


def ensure_app(config):
    if config.client_id:
        return az("ad", "app", "show", "--id", str(config.client_id))
    matches = [
        app for app in az("ad", "app", "list", "--display-name", config.app_registration_name)
        if app["displayName"] == config.app_registration_name
    ]
    if matches:
        raise BootstrapError(
            "An app with this display name already exists. Verify it and resume with "
            f"--client-id {matches[0]['appId']} (or choose another name)."
        )
    app = az("ad", "app", "create", "--display-name", config.app_registration_name,
             "--sign-in-audience", "AzureADMyOrg")
    print(f"Created Entra app. To resume, use --client-id {app['appId']}", flush=True)
    return app


def oidc_subject_prefix(repo):
    template = github("GET", f"repos/{repo}/actions/oidc/customization/sub")
    if not isinstance(template, dict) or template.get("use_default") is not True:
        raise BootstrapError("The repository uses a custom OIDC subject template; configure federated credentials manually.")
    owner, name = repo.split("/")
    prefix = template.get("sub_claim_prefix")
    immutable = template.get("use_immutable_subject")
    if immutable is True:
        pattern = rf"repo:{re.escape(owner)}@[0-9]+/{re.escape(name)}@[0-9]+"
    elif immutable is False:
        pattern = rf"repo:{re.escape(owner)}/{re.escape(name)}"
    else:
        raise BootstrapError("GitHub did not report the repository's OIDC subject format; inspect its settings before continuing.")
    if not isinstance(prefix, str) or not re.fullmatch(pattern, prefix, re.IGNORECASE):
        raise BootstrapError("GitHub returned an unexpected OIDC subject prefix; inspect its settings before continuing.")
    return prefix


def ensure_federation(app_id, repo, prefix, environment="beta"):
    credentials = az("ad", "app", "federated-credential", "list", "--id", app_id)
    changes = []
    for name, context in (("github-main", "ref:refs/heads/main"), (f"github-{environment}", f"environment:{environment}")):
        subject = f"{prefix}:{context}"
        expected = {"name": name, "issuer": ISSUER, "subject": subject, "audiences": [AUDIENCE]}
        existing = next((credential for credential in credentials if credential["name"] == name), None)
        if existing:
            if any(existing.get(key) != value for key, value in expected.items()):
                legacy = {**expected, "subject": f"repo:{repo}:{context}"}
                if subject == legacy["subject"] or any(existing.get(key) != value for key, value in legacy.items()):
                    raise BootstrapError(f"Federated credential {name} has different settings; inspect it before retrying.")
                changes.append(("update", name, expected))
        else:
            changes.append(("create", name, expected))
    for action, name, expected in changes:
        if action == "update":
            parameters = {key: value for key, value in expected.items() if key != "name"}
            az("ad", "app", "federated-credential", "update", "--id", app_id,
               "--federated-credential-id", name, "--parameters", json.dumps(parameters))
            print(f"Updated {name} to the repository's current OIDC subject.")
        else:
            az("ad", "app", "federated-credential", "create", "--id", app_id,
               "--parameters", json.dumps(expected))


def ensure_principal(app_id):
    principals = az("ad", "sp", "list", "--filter", f"appId eq '{app_id}'")
    if len(principals) > 1:
        raise BootstrapError("Multiple service principals match the app; inspect them before retrying.")
    if principals:
        return principals[0]["id"]
    return az("ad", "sp", "create", "--id", app_id)["id"]


def ensure_roles(config, principal):
    scope = f"/subscriptions/{config.subscription}"
    assignments = az("role", "assignment", "list", "--assignee-object-id", principal,
                     "--fill-principal-name", "false",
                     "--scope", scope, "--subscription", str(config.subscription))
    for role in ROLES:
        if not any(a["roleDefinitionName"] == role and a["scope"].lower() == scope.lower()
                   and not a.get("condition") for a in assignments):
            az("role", "assignment", "create", "--assignee-object-id", principal,
               "--assignee-principal-type", "ServicePrincipal", "--role", role,
               "--scope", scope, "--subscription", str(config.subscription))


def ensure_isolated_target(config):
    repo_variables = {v["name"]: v["value"] for v in json.loads(
        command("gh", "variable", "list", "--repo", config.repo, "--json", "name,value")
    )}
    other = "production" if config.environment == "beta" else "beta"
    environments = github_pages(f"repos/{config.repo}/environments?per_page=100", "environments")
    other_variables = {}
    if any(environment["name"] == other for environment in environments):
        other_variables = {v["name"]: v["value"] for v in json.loads(
            command("gh", "variable", "list", "--repo", config.repo, "--env", other, "--json", "name,value")
        )}
    group_key = "AZURE_RESOURCE_GROUP" if other == "beta" else "AZURE_PRODUCTION_RESOURCE_GROUP"
    other_group = other_variables.get(group_key, repo_variables.get(group_key))
    other_subscription = other_variables.get("AZURE_SUBSCRIPTION_ID", repo_variables.get("AZURE_SUBSCRIPTION_ID"))
    if other_group and other_subscription and other_group.lower() == config.resource_group.lower() and other_subscription.lower() == str(config.subscription).lower():
        raise BootstrapError(f"The {other} environment already targets this resource group and subscription; choose a separate resource group.")

    if config.environment == "beta":
        expected = {"AZURE_SUBSCRIPTION_ID": str(config.subscription), "AZURE_RESOURCE_GROUP": config.resource_group}
        for name, value in expected.items():
            if name in repo_variables and repo_variables[name].lower() != value.lower():
                raise BootstrapError(f"Repository variable {name} has a different value. Review it before retrying.")


def ensure_github_values(config, app_id, tenant):
    variables = {v["name"]: v["value"] for v in json.loads(
        command("gh", "variable", "list", "--repo", config.repo, "--env", config.environment, "--json", "name,value")
    )}
    expected = {
        "AZURE_CLIENT_ID": app_id, "AZURE_TENANT_ID": tenant,
        "AZURE_SUBSCRIPTION_ID": str(config.subscription),
        ("AZURE_RESOURCE_GROUP" if config.environment == "beta" else "AZURE_PRODUCTION_RESOURCE_GROUP"): config.resource_group,
    }
    if config.custom_domain:
        prefix = "PRODUCTION_" if config.environment == "production" else ""
        expected[f"{prefix}CUSTOM_DOMAIN"] = config.custom_domain
        if config.custom_domain_certificate_id:
            expected[f"{prefix}CUSTOM_DOMAIN_CERTIFICATE_ID"] = config.custom_domain_certificate_id
    for name, value in expected.items():
        if name in variables and variables[name] != value:
            raise BootstrapError(f"Environment variable {name} already has a different value. Review it before retrying.")
    for name, value in expected.items():
        if name not in variables:
            command("gh", "variable", "set", name, "--repo", config.repo, "--env", config.environment, input_text=value)

    secrets = json.loads(command("gh", "secret", "list", "--repo", config.repo,
                                 "--env", config.environment, "--json", "name"))
    existing = {secret["name"] for secret in secrets}
    for name in ("POSTGRES_ADMIN_PASSWORD", "APP_DB_PASSWORD"):
        if name in existing:
            continue
        password = getpass.getpass(f"New {name} (input hidden): ")
        confirmation = getpass.getpass(f"Confirm {name}: ")
        classes = (string.ascii_lowercase, string.ascii_uppercase, string.digits, string.punctuation)
        if not 16 <= len(password) <= 128 or sum(any(c in group for c in password) for group in classes) < 3 or password != confirmation:
            raise BootstrapError(f"{name} must be 16-128 characters, use at least three character classes, and match the confirmation.")
        command("gh", "secret", "set", name, "--repo", config.repo, "--env", config.environment,
                input_text=password)


def bootstrap(config):
    subscription = str(config.subscription)
    account = az("account", "show", "--subscription", subscription)
    active = az("account", "show")
    if account["tenantId"] != active["tenantId"]:
        raise BootstrapError(f"Azure CLI active tenant differs from the subscription tenant. Run az login --tenant {account['tenantId']} and retry.")
    command("gh", "api", f"repos/{config.repo}")
    subject_prefix = oidc_subject_prefix(config.repo)
    print(f"Target: {config.repo}, environment {config.environment}, resource group {config.resource_group}, subscription {subscription}, tenant {account['tenantId']}.")
    print("This grants Contributor, Role Based Access Control Administrator and AcrPush over the entire subscription.")
    print("Existing bootstrap-managed legacy GitHub federated credentials may be updated to match the repository's OIDC subject.")
    if not config.yes and input("Type yes to continue: ").strip() != "yes":
        raise BootstrapError("Cancelled; no changes made.")
    ensure_isolated_target(config)
    ensure_environment(config)
    app = ensure_app(config)
    app_id = app["appId"]
    ensure_federation(app_id, config.repo, subject_prefix, config.environment)
    ensure_roles(config, ensure_principal(app_id))
    for provider in PROVIDERS:
        az("provider", "register", "--namespace", provider, "--subscription", subscription)
    ensure_github_values(config, app_id, account["tenantId"])
    print(f"{config.environment} prerequisites configured. Provider registration can take several minutes.")


def default_subscription():
    try:
        account = az("account", "show")
    except BootstrapError as exc:
        raise BootstrapError("Could not read the active Azure subscription. Run az login and az account set, or pass --subscription.") from exc
    if not isinstance(account, dict) or not account.get("id"):
        raise BootstrapError("Azure CLI did not return an active subscription ID. Run az account set or pass --subscription.")
    return account["id"]


def default_repo():
    try:
        remote = command("git", "remote", "get-url", "origin").strip()
    except BootstrapError as exc:
        raise BootstrapError("Could not read the origin Git remote. Configure it or pass --repo OWNER/REPO.") from exc
    match = re.fullmatch(
        r"(?:git@github\.com:|(?:https|ssh)://(?:git@)?github\.com/)"
        r"([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+?)(?:\.git)?/?",
        remote, re.IGNORECASE,
    )
    if not match:
        raise BootstrapError("The origin remote is not a supported github.com repository URL. Pass --repo OWNER/REPO.")
    return f"{match.group(1)}/{match.group(2)}"


def resolve_inputs(args):
    values = vars(args).copy()
    environment = values.get("environment", "beta")
    if values["resource_group"] is None:
        values["resource_group"] = f"rg-perks-and-pawns-{environment}-neu"
    if values["app_registration_name"] is None:
        values["app_registration_name"] = f"perks-and-pawns-{environment}-github"
    if values["subscription"] is None:
        values["subscription"] = default_subscription()
    if values["repo"] is None:
        values["repo"] = default_repo()
    if not values["reviewer"] and not values["allow_unreviewed"]:
        if not sys.stdin.isatty():
            raise BootstrapError("Specify --reviewer USER or explicitly pass --allow-unreviewed.")
        reviewer = input(
            "GitHub deployment reviewer username (or type 'unreviewed' to allow deployments without approval): "
        ).strip()
        if reviewer == "unreviewed":
            values["allow_unreviewed"] = True
        elif reviewer:
            values["reviewer"] = reviewer
        else:
            raise BootstrapError("Specify a reviewer or explicitly type 'unreviewed'.")
    return Inputs(**values)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--environment", choices=("beta", "production"), default="beta")
    parser.add_argument("--subscription", help="Azure subscription ID (default: active Azure CLI subscription)")
    parser.add_argument("--repo", help="GitHub owner/repository (default: origin Git remote)")
    parser.add_argument("--resource-group", help="Resource group name (default: rg-perks-and-pawns-<environment>-neu)")
    parser.add_argument("--app-registration-name", help="Entra app name (default: perks-and-pawns-<environment>-github)")
    parser.add_argument("--custom-domain", help="Optional custom hostname; uses an existing managed certificate when its ID is omitted")
    parser.add_argument("--custom-domain-certificate-id", help="Optional Container Apps environment certificate ID, for example a bring-your-own certificate")
    parser.add_argument("--client-id", help="Reuse a verified existing Entra application")
    parser.add_argument("--reviewer", help="GitHub username to require as deployment reviewer")
    parser.add_argument("--allow-unreviewed", action="store_true", help="Explicitly allow an environment without a reviewer")
    parser.add_argument("--yes", action="store_true", help="Confirm subscription-wide role assignments")
    try:
        bootstrap(resolve_inputs(parser.parse_args()))
    except (BootstrapError, ValidationError, KeyboardInterrupt, EOFError) as exc:
        print(f"Bootstrap stopped: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
