import json
import sys
import unittest
from argparse import Namespace
from pathlib import Path
from unittest.mock import call, patch

from pydantic import ValidationError

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import bootstrap_beta as bootstrap


SUBSCRIPTION = "11111111-1111-1111-1111-111111111111"
CLIENT_ID = "22222222-2222-2222-2222-222222222222"


def config(**kwargs):
    return bootstrap.Inputs(
        subscription=SUBSCRIPTION,
        repo="owner/repo",
        resource_group="rg-beta",
        app_registration_name="beta-app",
        **kwargs,
    )


def args(**kwargs):
    values = {
        "subscription": None, "repo": None,
        "resource_group": "rg-perks-and-pawns-beta",
        "app_registration_name": "perks-and-pawns-beta-github",
        "client_id": None, "reviewer": None, "allow_unreviewed": False, "yes": False,
    }
    values.update(kwargs)
    return Namespace(**values)


class BootstrapTests(unittest.TestCase):
    @patch.object(bootstrap, "command", return_value="")
    def test_azure_commands_can_succeed_without_output(self, command):
        self.assertIsNone(bootstrap.az("provider", "register", "--namespace", "Microsoft.App"))

    def test_requires_an_explicit_review_policy_and_valid_repository(self):
        with self.assertRaises(ValidationError):
            config()
        with self.assertRaises(ValidationError):
            config(reviewer="alice", allow_unreviewed=True)
        with self.assertRaises(ValidationError):
            bootstrap.Inputs(subscription=SUBSCRIPTION, repo="owner/repo/extra",
                             resource_group="rg-beta", app_registration_name="app",
                             allow_unreviewed=True)
        with self.assertRaises(ValidationError):
            config(allow_unreviewed=True, custom_domain="game.example.com")

    @patch.object(bootstrap, "command")
    @patch.object(bootstrap, "az", return_value={"id": SUBSCRIPTION})
    def test_defaults_use_active_subscription_and_github_origin(self, az, command):
        for remote in (
            "https://github.com/owner/repo.git\n",
            "git@github.com:owner/repo.git\n",
            "ssh://git@github.com/owner/repo\n",
        ):
            with self.subTest(remote=remote):
                command.return_value = remote
                settings = bootstrap.resolve_inputs(args(reviewer="alice"))
                self.assertEqual(str(settings.subscription), SUBSCRIPTION)
                self.assertEqual(settings.repo, "owner/repo")
        az.assert_called_with("account", "show")
        command.assert_called_with("git", "remote", "get-url", "origin")

    @patch.object(bootstrap, "bootstrap")
    @patch("builtins.input", return_value="alice")
    @patch.object(bootstrap.sys.stdin, "isatty", return_value=True)
    @patch.object(bootstrap, "command", return_value="https://github.com/owner/repo.git")
    @patch.object(bootstrap, "az", return_value={"id": SUBSCRIPTION})
    @patch.object(bootstrap.sys, "argv", ["bootstrap_beta.py"])
    def test_no_arguments_uses_defaults_and_prompts_for_review(self, az, command, isatty,
                                                              user_input, run_bootstrap):
        self.assertEqual(bootstrap.main(), 0)
        settings = run_bootstrap.call_args.args[0]
        self.assertEqual((str(settings.subscription), settings.repo, settings.reviewer),
                         (SUBSCRIPTION, "owner/repo", "alice"))
        self.assertFalse(settings.allow_unreviewed)
        self.assertFalse(settings.yes)

    @patch.object(bootstrap, "command")
    @patch.object(bootstrap, "az")
    def test_explicit_target_overrides_skip_discovery(self, az, command):
        settings = bootstrap.resolve_inputs(args(
            subscription=SUBSCRIPTION, repo="other/project", reviewer="alice",
        ))
        self.assertEqual(settings.repo, "other/project")
        az.assert_not_called()
        command.assert_not_called()

    @patch.object(bootstrap, "command")
    def test_rejects_non_github_or_unavailable_remote(self, command):
        for remote in ("https://github.com.example.com/owner/repo.git", "/local/path"):
            command.return_value = remote
            with self.subTest(remote=remote), self.assertRaisesRegex(bootstrap.BootstrapError, "--repo"):
                bootstrap.default_repo()
        command.side_effect = bootstrap.BootstrapError("missing")
        with self.assertRaisesRegex(bootstrap.BootstrapError, "--repo"):
            bootstrap.default_repo()

    @patch.object(bootstrap, "az")
    def test_missing_active_subscription_has_actionable_error(self, az):
        for result in ({}, None):
            az.return_value = result
            with self.assertRaisesRegex(bootstrap.BootstrapError, "az account set"):
                bootstrap.default_subscription()
        az.side_effect = bootstrap.BootstrapError("not logged in")
        with self.assertRaisesRegex(bootstrap.BootstrapError, "az login"):
            bootstrap.default_subscription()

    @patch("builtins.input")
    @patch.object(bootstrap.sys.stdin, "isatty", return_value=True)
    def test_interactive_review_policy_requires_an_explicit_choice(self, isatty, user_input):
        target = args(subscription=SUBSCRIPTION, repo="owner/repo")
        user_input.return_value = "alice"
        self.assertEqual(bootstrap.resolve_inputs(target).reviewer, "alice")
        user_input.return_value = "unreviewed"
        self.assertTrue(bootstrap.resolve_inputs(target).allow_unreviewed)
        user_input.return_value = ""
        with self.assertRaisesRegex(bootstrap.BootstrapError, "explicitly"):
            bootstrap.resolve_inputs(target)

    @patch.object(bootstrap.sys.stdin, "isatty", return_value=False)
    def test_non_interactive_review_policy_requires_a_flag(self, isatty):
        with self.assertRaisesRegex(bootstrap.BootstrapError, "--reviewer"):
            bootstrap.resolve_inputs(args(subscription=SUBSCRIPTION, repo="owner/repo"))

    @patch.object(bootstrap, "az")
    def test_federation_creates_both_exact_subjects_and_rejects_drift(self, az):
        az.return_value = []
        bootstrap.ensure_federation(CLIENT_ID, "owner/repo", "repo:owner@1/repo@2")
        created = [json.loads(c.args[-1]) for c in az.call_args_list[1:]]
        self.assertEqual([x["subject"] for x in created], [
            "repo:owner@1/repo@2:ref:refs/heads/main",
            "repo:owner@1/repo@2:environment:beta",
        ])
        self.assertTrue(all(x["issuer"] == bootstrap.ISSUER and x["audiences"] == [bootstrap.AUDIENCE]
                            for x in created))
        az.reset_mock()
        az.return_value = [{"name": "github-main", "issuer": "https://wrong"}]
        with self.assertRaises(bootstrap.BootstrapError):
            bootstrap.ensure_federation(CLIENT_ID, "owner/repo", "repo:owner@1/repo@2")
        self.assertEqual(az.call_count, 1)

    @patch.object(bootstrap, "az", return_value=[])
    def test_production_federation_uses_production_environment_subject(self, az):
        bootstrap.ensure_federation(CLIENT_ID, "owner/repo", "repo:owner/repo", "production")
        created = [json.loads(c.args[-1]) for c in az.call_args_list[1:]]
        self.assertEqual(created[1]["name"], "github-production")
        self.assertEqual(created[1]["subject"], "repo:owner/repo:environment:production")

    @patch.object(bootstrap, "github")
    def test_oidc_subject_prefix_supports_default_formats_and_rejects_unexpected_settings(self, github):
        for immutable, prefix in (
            (False, "repo:owner/repo"),
            (True, "repo:owner@1/repo@2"),
        ):
            github.return_value = {"use_default": True, "use_immutable_subject": immutable,
                                   "sub_claim_prefix": prefix}
            self.assertEqual(bootstrap.oidc_subject_prefix("owner/repo"), prefix)
        for template in (
            {"use_default": False, "use_immutable_subject": True, "sub_claim_prefix": "repo:owner@1/repo@2"},
            {"use_default": True, "use_immutable_subject": True, "sub_claim_prefix": "repo:other@1/repo@2"},
            {"use_default": True, "use_immutable_subject": True, "sub_claim_prefix": "repo:owner/repo"},
            {"use_default": True},
        ):
            github.return_value = template
            with self.subTest(template=template), self.assertRaises(bootstrap.BootstrapError):
                bootstrap.oidc_subject_prefix("owner/repo")

    @patch.object(bootstrap, "az")
    def test_updates_only_matching_legacy_federated_credentials(self, az):
        az.return_value = [
            {"name": name, "issuer": bootstrap.ISSUER, "audiences": [bootstrap.AUDIENCE],
             "subject": f"repo:owner/repo:{context}"}
            for name, context in (("github-main", "ref:refs/heads/main"),
                                  ("github-beta", "environment:beta"))
        ]
        bootstrap.ensure_federation(CLIENT_ID, "owner/repo", "repo:owner@1/repo@2")
        updates = [c.args for c in az.call_args_list[1:]]
        self.assertEqual(len(updates), 2)
        self.assertTrue(all(c[:4] == ("ad", "app", "federated-credential", "update") for c in updates))
        self.assertEqual([json.loads(c[-1])["subject"] for c in updates], [
            "repo:owner@1/repo@2:ref:refs/heads/main",
            "repo:owner@1/repo@2:environment:beta",
        ])
        self.assertTrue(all("name" not in json.loads(c[-1]) for c in updates))

    @patch.object(bootstrap, "az")
    def test_federation_checks_all_existing_credentials_before_updating(self, az):
        az.return_value = [
            {"name": "github-main", "issuer": bootstrap.ISSUER, "audiences": [bootstrap.AUDIENCE],
             "subject": "repo:owner/repo:ref:refs/heads/main"},
            {"name": "github-beta", "issuer": "unexpected", "audiences": [bootstrap.AUDIENCE],
             "subject": "repo:owner/repo:environment:beta"},
        ]
        with self.assertRaises(bootstrap.BootstrapError):
            bootstrap.ensure_federation(CLIENT_ID, "owner/repo", "repo:owner@1/repo@2")
        self.assertEqual(az.call_count, 1)

    @patch.object(bootstrap, "az")
    def test_existing_matching_federated_credentials_are_left_unchanged(self, az):
        az.return_value = [
            {"name": name, "issuer": bootstrap.ISSUER, "audiences": [bootstrap.AUDIENCE],
             "subject": f"repo:owner@1/repo@2:{context}"}
            for name, context in (("github-main", "ref:refs/heads/main"),
                                  ("github-beta", "environment:beta"))
        ]
        bootstrap.ensure_federation(CLIENT_ID, "owner/repo", "repo:owner@1/repo@2")
        self.assertEqual(az.call_count, 1)

    @patch.object(bootstrap, "az")
    def test_subscription_roles_skip_existing_unconditional_assignments(self, az):
        scope = f"/subscriptions/{SUBSCRIPTION}"
        az.return_value = [{"roleDefinitionName": "Contributor", "scope": scope, "condition": None}]
        bootstrap.ensure_roles(config(allow_unreviewed=True), "principal")
        creates = [c.args for c in az.call_args_list if c.args[:3] == ("role", "assignment", "create")]
        self.assertEqual(len(creates), 2)
        self.assertTrue(all(scope in args for args in creates))
        self.assertTrue(any("Role Based Access Control Administrator" in args for args in creates))
        self.assertTrue(any("AcrPush" in args for args in creates))

    @patch.object(bootstrap, "github")
    @patch.object(bootstrap, "github_pages")
    def test_environment_creates_main_policy_and_keeps_reviewer(self, pages, github):
        pages.side_effect = [[], []]
        github.side_effect = [
            {"id": 123}, None,
            {"deployment_branch_policy": {"custom_branch_policies": True, "protected_branches": False},
             "protection_rules": [{"type": "required_reviewers",
                                   "reviewers": [{"reviewer": {"id": 123}}]}]},
            None,
        ]
        bootstrap.ensure_environment(config(reviewer="alice"))
        self.assertIn(call("PUT", "repos/owner/repo/environments/beta", {
            "deployment_branch_policy": {"protected_branches": False, "custom_branch_policies": True},
            "reviewers": [{"type": "User", "id": 123}],
        }), github.call_args_list)
        self.assertIn(call("POST", "repos/owner/repo/environments/beta/deployment-branch-policies",
                           {"name": "main", "type": "branch"}), github.call_args_list)

    @patch.object(bootstrap, "github")
    @patch.object(bootstrap, "github_pages")
    def test_environment_rejects_other_branch_policies_without_mutating(self, pages, github):
        pages.side_effect = [[{
            "name": "beta",
            "deployment_branch_policy": {"custom_branch_policies": True, "protected_branches": False},
            "protection_rules": [],
        }], [{"name": "*", "type": "branch"}]]
        with self.assertRaises(bootstrap.BootstrapError):
            bootstrap.ensure_environment(config(allow_unreviewed=True))
        github.assert_not_called()

    @patch.object(bootstrap, "github")
    @patch.object(bootstrap, "github_pages")
    def test_production_environment_is_separate(self, pages, github):
        pages.side_effect = [[], []]
        github.side_effect = [
            None,
            {"deployment_branch_policy": {"custom_branch_policies": True, "protected_branches": False},
             "protection_rules": []},
            None,
        ]
        bootstrap.ensure_environment(config(environment="production", allow_unreviewed=True))
        self.assertEqual(github.call_args_list[0].args[1], "repos/owner/repo/environments/production")
        self.assertIn("/production/", github.call_args_list[-1].args[1])

    @patch.object(bootstrap, "command")
    def test_existing_variable_conflicts_stop_before_writes(self, command):
        command.return_value = json.dumps([{"name": "AZURE_CLIENT_ID", "value": "different"}])
        with self.assertRaises(bootstrap.BootstrapError):
            bootstrap.ensure_github_values(config(allow_unreviewed=True), CLIENT_ID, "tenant")
        self.assertEqual(command.call_count, 1)

    @patch.object(bootstrap.getpass, "getpass")
    @patch.object(bootstrap, "command")
    def test_secrets_are_sent_on_stdin_and_existing_secrets_preserved(self, command, getpass):
        command.side_effect = [
            "[]", "", "", "", "",
            json.dumps([{"name": "APP_DB_PASSWORD"}]),
            "",
        ]
        getpass.side_effect = ["LongPassword123!", "LongPassword123!"]
        bootstrap.ensure_github_values(config(allow_unreviewed=True), CLIENT_ID, "tenant")
        secret_call = command.call_args_list[-1]
        self.assertEqual(secret_call.kwargs["input_text"], "LongPassword123!")
        self.assertNotIn("LongPassword123!", secret_call.args)
        self.assertIn("POSTGRES_ADMIN_PASSWORD", secret_call.args)

    @patch.object(bootstrap, "command")
    def test_production_values_and_optional_domain_are_environment_scoped(self, command):
        command.side_effect = ["[]"] + [""] * 6 + [json.dumps([
            {"name": "POSTGRES_ADMIN_PASSWORD"}, {"name": "APP_DB_PASSWORD"},
        ])]
        bootstrap.ensure_github_values(config(
            environment="production", allow_unreviewed=True,
            custom_domain="game.example.com", custom_domain_certificate_id="/certificate/id",
        ), CLIENT_ID, "tenant")
        writes = [c for c in command.call_args_list if c.args[:3] == ("gh", "variable", "set")]
        self.assertEqual(len(writes), 6)
        self.assertTrue(all(c.args[-2:] == ("--env", "production") for c in writes))
        self.assertIn("AZURE_PRODUCTION_RESOURCE_GROUP", [c.args[3] for c in writes])
        self.assertIn("PRODUCTION_CUSTOM_DOMAIN", [c.args[3] for c in writes])

    def test_production_defaults_are_distinct(self):
        settings = bootstrap.resolve_inputs(args(
            subscription=SUBSCRIPTION, repo="owner/repo", reviewer="alice",
            environment="production", resource_group=None, app_registration_name=None,
        ))
        self.assertEqual(settings.resource_group, "rg-perks-and-pawns-production-neu")
        self.assertEqual(settings.app_registration_name, "perks-and-pawns-production-github")

    @patch.object(bootstrap, "github_pages", return_value=[{"name": "beta"}])
    @patch.object(bootstrap, "command")
    def test_production_rejects_beta_target_before_writes(self, command, pages):
        command.side_effect = [
            json.dumps([{"name": "AZURE_SUBSCRIPTION_ID", "value": SUBSCRIPTION}]),
            json.dumps([{"name": "AZURE_RESOURCE_GROUP", "value": "RG-BETA"}]),
        ]
        with self.assertRaisesRegex(bootstrap.BootstrapError, "separate resource group"):
            bootstrap.ensure_isolated_target(config(environment="production", allow_unreviewed=True))
        self.assertEqual(command.call_count, 2)

    @patch.object(bootstrap, "az")
    def test_existing_app_is_never_adopted_by_name(self, az):
        az.return_value = [{"displayName": "beta-app", "appId": CLIENT_ID}]
        with self.assertRaisesRegex(bootstrap.BootstrapError, "--client-id"):
            bootstrap.ensure_app(config(allow_unreviewed=True))
        self.assertEqual(az.call_count, 1)

    @patch.object(bootstrap, "command")
    @patch.object(bootstrap, "az")
    def test_mismatched_tenant_stops_before_mutation(self, az, command):
        az.side_effect = [{"tenantId": "target"}, {"tenantId": "active"}]
        with self.assertRaisesRegex(bootstrap.BootstrapError, "az login --tenant"):
            bootstrap.bootstrap(config(allow_unreviewed=True, yes=True))
        command.assert_not_called()

    @patch("builtins.input", return_value="no")
    @patch.object(bootstrap, "ensure_environment")
    @patch.object(bootstrap, "oidc_subject_prefix", return_value="repo:owner/repo")
    @patch.object(bootstrap, "command")
    @patch.object(bootstrap, "az", return_value={"tenantId": "tenant"})
    def test_declined_confirmation_makes_no_changes(self, az, command, prefix, environment, user_input):
        with self.assertRaisesRegex(bootstrap.BootstrapError, "Cancelled"):
            bootstrap.bootstrap(config(allow_unreviewed=True))
        environment.assert_not_called()
        self.assertTrue(all(c.args[:2] == ("account", "show") for c in az.call_args_list))

    @patch.object(bootstrap, "ensure_github_values")
    @patch.object(bootstrap, "ensure_roles")
    @patch.object(bootstrap, "ensure_principal", return_value="principal")
    @patch.object(bootstrap, "ensure_federation")
    @patch.object(bootstrap, "ensure_app", return_value={"appId": CLIENT_ID})
    @patch.object(bootstrap, "ensure_environment")
    @patch.object(bootstrap, "ensure_isolated_target")
    @patch.object(bootstrap, "oidc_subject_prefix", return_value="repo:owner@1/repo@2")
    @patch.object(bootstrap, "command")
    @patch.object(bootstrap, "az")
    def test_bootstrap_orchestrates_all_prerequisites(self, az, command, prefix, isolated, environment, app,
                                                     federation, principal, roles, values):
        az.side_effect = [{"tenantId": "tenant"}, {"tenantId": "tenant"}] + [None] * len(bootstrap.PROVIDERS)
        settings = config(allow_unreviewed=True, yes=True)
        bootstrap.bootstrap(settings)
        environment.assert_called_once_with(settings)
        isolated.assert_called_once_with(settings)
        federation.assert_called_once_with(CLIENT_ID, "owner/repo", "repo:owner@1/repo@2", "beta")
        roles.assert_called_once_with(settings, "principal")
        values.assert_called_once_with(settings, CLIENT_ID, "tenant")
        registrations = [c.args for c in az.call_args_list if c.args[:2] == ("provider", "register")]
        self.assertEqual(len(registrations), len(bootstrap.PROVIDERS))
        self.assertTrue(all(SUBSCRIPTION in args for args in registrations))


if __name__ == "__main__":
    unittest.main()
