# The caller configures providers. Only one instance owns a repository's settings.
# Adopt an existing repository by importing it rather than creating another.
data "github_user" "maintainer" {
  for_each = var.owners

  username = each.value
}

resource "github_repository" "self" {
  name        = var.repo_name
  description = var.description
  visibility  = var.visibility

  has_issues      = var.has_issues
  has_discussions = false
  has_projects    = false
  has_wiki        = false

  allow_auto_merge       = false
  allow_merge_commit     = false
  allow_squash_merge     = true
  allow_rebase_merge     = false
  delete_branch_on_merge = true
  archive_on_destroy     = true

  lifecycle {
    prevent_destroy = true
  }
}

locals {
  # The provider compares data with the full policy returned by GitHub.
  private_fork_policy = {
    run_workflows_from_fork_pull_requests  = false
    send_write_tokens_to_workflows         = false
    send_secrets_and_variables             = false
    require_approval_for_fork_pr_workflows = false
  }

  labels = merge(
    {
      dependabot = {
        color       = "1d76db"
        description = "Tracks a Dependabot update PR or security alert."
      }
    },
    var.factory_automatic_label ? {
      factory-automatic = {
        color       = "5319e7"
        description = "Opt in at issue creation to an agent workspace and triage (billed runtime)."
      }
    } : {},
    var.labels,
  )
}

# Per-label resources deliberately leave other labels alone.
resource "github_issue_label" "self" {
  for_each = local.labels

  repository  = github_repository.self.name
  name        = each.key
  color       = each.value.color
  description = each.value.description
}

resource "github_repository_collaborator" "member" {
  for_each = var.members

  repository = github_repository.self.name
  username   = each.value
  permission = "push"
}

resource "github_actions_repository_permissions" "self" {
  repository           = github_repository.self.name
  enabled              = true
  allowed_actions      = "selected"
  sha_pinning_required = true

  allowed_actions_config {
    github_owned_allowed = true
    verified_allowed     = true
    patterns_allowed     = var.allowed_action_patterns
  }
}

# GitHub exposes this approval policy only for public repositories.
resource "restapi_object" "fork_workflow_approval" {
  count      = var.visibility == "public" ? 1 : 0
  depends_on = [github_actions_repository_permissions.self]

  path          = "/repos/${github_repository.self.full_name}/actions/permissions"
  object_id     = "fork-pr-contributor-approval"
  create_path   = "/repos/${github_repository.self.full_name}/actions/permissions/{id}"
  create_method = "PUT"

  # Removing this singleton from state must not weaken the remote policy.
  destroy_method = "GET"
  data           = jsonencode({ approval_policy = "all_external_contributors" })
}

# This setting applies before any fork-controlled workflow can select a runner
# or an environment. A job-level same-repository check alone cannot enforce it.
resource "restapi_object" "private_fork_workflows" {
  count      = var.internal_workflows ? 1 : 0
  depends_on = [github_actions_repository_permissions.self]

  path           = "/repos/${github_repository.self.full_name}/actions/permissions"
  object_id      = "fork-pr-workflows-private-repos"
  create_path    = "/repos/${github_repository.self.full_name}/actions/permissions/{id}"
  create_method  = "PUT"
  destroy_method = "GET"
  data           = jsonencode(local.private_fork_policy)
}

resource "github_repository_vulnerability_alerts" "self" {
  repository = github_repository.self.name
  enabled    = true
}

resource "github_repository_dependabot_security_updates" "self" {
  depends_on = [github_repository_vulnerability_alerts.self]

  repository = github_repository.self.name
  enabled    = true
}

resource "github_branch_protection" "main" {
  repository_id           = github_repository.self.node_id
  pattern                 = var.main_branch
  enforce_admins          = true
  allows_deletions        = false
  allows_force_pushes     = false
  force_push_bypassers    = []
  required_linear_history = true
  require_signed_commits  = true

  required_status_checks {
    strict   = true
    contexts = var.required_checks
  }

  lifecycle {
    prevent_destroy = true
  }
}

resource "github_repository_environment" "main" {
  for_each   = var.environments
  depends_on = [restapi_object.private_fork_workflows]

  repository  = github_repository.self.name
  environment = each.value

  dynamic "deployment_branch_policy" {
    for_each = var.internal_workflows && each.key == "nonprod" ? [] : [true]
    content {
      protected_branches     = false
      custom_branch_policies = true
    }
  }
}

resource "github_repository_environment_deployment_policy" "main" {
  for_each = var.internal_workflows ? setsubtract(var.environments, ["nonprod"]) : var.environments

  repository     = github_repository.self.name
  environment    = github_repository_environment.main[each.key].environment
  branch_pattern = var.main_branch
}
