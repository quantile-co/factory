# The caller supplies repository/actor IDs; this module needs no GitHub provider.
resource "random_id" "state" {
  byte_length = 2
}

resource "google_project" "state" {
  name                = "${var.project_prefix}-${random_id.state.hex}"
  project_id          = "${var.project_prefix}-${random_id.state.hex}"
  folder_id           = var.folder_id
  billing_account     = var.billing_account
  auto_create_network = false
  deletion_policy     = "PREVENT"

  lifecycle {
    prevent_destroy = true
  }
}

resource "google_project_service" "storage" {
  project            = google_project.state.project_id
  service            = "storage.googleapis.com"
  disable_on_destroy = false
}

resource "google_project_iam_audit_config" "storage" {
  project = google_project.state.project_id
  service = "storage.googleapis.com"

  audit_log_config {
    log_type = "ADMIN_READ"
  }

  audit_log_config {
    log_type = "DATA_READ"
  }

  audit_log_config {
    log_type = "DATA_WRITE"
  }
}

# Cloud Audit Logs records storage access; main.rego requires all three log types.
# https://cloud.google.com/storage/docs/access-logs#should-you-use
# nosemgrep: terraform.gcp.security.gcp-cloud-storage-logging.gcp-cloud-storage-logging
resource "google_storage_bucket" "state" {
  depends_on = [google_project_service.storage, google_project_iam_audit_config.storage]

  project                     = google_project.state.project_id
  name                        = "${google_project.state.project_id}-tf-state"
  location                    = var.tf_state_location
  force_destroy               = false
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"

  versioning {
    enabled = true
  }

  lifecycle_rule {
    action {
      type = "Delete"
    }
    condition {
      days_since_noncurrent_time = 90
    }
  }

  # Plan cleanup is prefix-scoped and asynchronous.
  lifecycle_rule {
    action {
      type = "Delete"
    }
    condition {
      age            = 1
      matches_prefix = ["plans/"]
    }
  }

  lifecycle_rule {
    action {
      type = "Delete"
    }
    condition {
      days_since_noncurrent_time = 1
      matches_prefix             = ["plans/"]
    }
  }

  lifecycle {
    prevent_destroy = true
  }
}

# Human plan and build review must work after bootstrap Owner access is removed.
# The object-prefix condition excludes state and bucket-wide object listing.
resource "google_storage_bucket_iam_member" "plan_reader" {
  for_each = var.owners

  bucket = google_storage_bucket.state.name
  role   = "roles/storage.objectViewer"
  member = "user:${each.value}"

  condition {
    title      = "read-saved-plans"
    expression = "resource.name.startsWith(\"projects/_/buckets/${google_storage_bucket.state.name}/objects/plans/\") || resource.name.startsWith(\"projects/_/buckets/${google_storage_bucket.state.name}/objects/builds/\")"
  }

  lifecycle {
    create_before_destroy = true
  }
}

# Match the entire signed GitHub run tuple emitted by Q0, as one IAM selector.
locals {
  first_attempt_principals = {
    for phase in ["build", "plan", "apply"] : phase => {
      for login, actor in var.gh_owner_ids : login =>
      "principalSet://iam.googleapis.com/${var.wif_pool}/attribute.context/${replace(join(":", [
        var.github_repository.owner_id, var.gh_repo_id, actor,
        "${var.github_repository.full_name}/.github/workflows/${phase}.yaml@refs/heads/main",
        "refs/heads/main", "workflow_dispatch", "prod",
      ]), "/", "~")}"
    }
  }

  # The shared context preserves the seven-field value for attempt 1 and
  # appends :retry for later attempts. Never grant that value Apply access.
  workflow_principals = {
    for phase, members in local.first_attempt_principals : phase => merge(members, {
      for login, member in members : "${login}/retry" => "${member}:retry"
      if phase != "apply"
    })
  }
}

locals {
  image_builders = var.image_repository == null ? {} : local.workflow_principals.build
}

resource "google_artifact_registry_repository_iam_member" "build_publisher" {
  for_each   = local.image_builders
  project    = google_project.state.project_id
  location   = var.image_repository.location
  repository = var.image_repository.name
  role       = "roles/artifactregistry.writer"
  member     = each.value
}

resource "google_storage_bucket_iam_member" "build_receipt_creator" {
  for_each = local.image_builders
  bucket   = google_storage_bucket.state.name
  role     = "roles/storage.objectCreator"
  member   = each.value
  condition {
    title      = "create-build-receipts"
    expression = "resource.name.startsWith('projects/_/buckets/${google_storage_bucket.state.name}/objects/builds/${var.gh_repo_id}/')"
  }
}

resource "google_project_iam_member" "plan_viewer" {
  for_each = local.workflow_principals.plan
  project  = google_project.state.project_id
  role     = "roles/viewer"
  member   = each.value
}

# Object access does not allow Plan to refresh the bucket's IAM members.
resource "google_project_iam_custom_role" "backend_policy_reader" {
  project     = google_project.state.project_id
  role_id     = "backendPolicyReader"
  title       = "Read backend bucket policy"
  permissions = ["storage.buckets.getIamPolicy"]
}

resource "google_storage_bucket_iam_member" "plan_backend_policy" {
  for_each = local.workflow_principals.plan
  bucket   = google_storage_bucket.state.name
  role     = google_project_iam_custom_role.backend_policy_reader.name
  member   = each.value
}

resource "google_storage_bucket_iam_member" "plan_backend_reader" {
  for_each = local.workflow_principals.plan
  bucket   = google_storage_bucket.state.name
  role     = "roles/storage.objectViewer"
  member   = each.value
}

resource "google_storage_bucket_iam_member" "plan_writer" {
  for_each = local.workflow_principals.plan
  bucket   = google_storage_bucket.state.name
  role     = "roles/storage.objectCreator"
  member   = each.value
  condition {
    title      = "create-saved-plans"
    expression = "resource.name.startsWith('projects/_/buckets/${google_storage_bucket.state.name}/objects/plans/${var.gh_repo_id}/')"
  }
}

resource "google_storage_bucket_iam_member" "plan_lock" {
  for_each = local.workflow_principals.plan
  bucket   = google_storage_bucket.state.name
  role     = "roles/storage.objectAdmin"
  member   = each.value
  condition {
    title      = "manage-backend-locks"
    expression = "resource.name.startsWith('projects/_/buckets/${google_storage_bucket.state.name}/objects/') && resource.name.endsWith('.tflock')"
  }
}

# Only the protected Apply principal administers the project.
# Do not grant persistent project Owner access to the bootstrap human.
resource "google_project_iam_member" "pipeline_owner" {
  for_each = local.workflow_principals.apply

  project = google_project.state.project_id
  role    = "roles/owner"
  member  = each.value

  lifecycle {
    create_before_destroy = true
  }
}
