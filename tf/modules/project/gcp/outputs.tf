output "workflow_principals" {
  description = "Build, Plan and Apply WIF principals keyed by project owner login; Build and Plan also include later attempts under login/retry keys."
  value       = local.workflow_principals
}

output "bucket_policy_reader_role" {
  description = "Custom role that reads a Cloud Storage bucket's IAM policy. Grant it on each bucket the workflow must refresh."
  value       = google_project_iam_custom_role.backend_policy_reader.name
}

output "tf_state_bucket" {
  description = "Private, versioned bucket name for the caller's remote backend."
  value       = google_storage_bucket.state.name
}

output "project_id" {
  description = "Dedicated GCP project ID containing the state bucket."
  value       = google_project.state.project_id
}

output "project_number" {
  description = "GCP project number."
  value       = google_project.state.number
}
