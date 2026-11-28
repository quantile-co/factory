variable "allowed_action_patterns" {
  description = "Repository-level patterns allowed when selecting GitHub Actions."
  type        = set(string)
  default = [
    "quantile-co/factory/.github/workflows/*@*",
    "cachix/install-nix-action@13d8dd58da0234aa297dedd986986ccb8e7f3e24",
    "cachix/install-nix-action@448cde739abec1eaf0646249e3d25bb8d9bc7702",
    "cachix/install-nix-action@75c75c31ebece974e48ebc36b4ad125bd97bd97b",
    "cachix/install-nix-action@3dc140bfc76c49fbd4dd958429132e3746bcb086",
    "cachix/cachix-action@38b082610b782e7e93e209c35fd730d399dee866",
    "namespacelabs/nscloud-cache-action@1124a6f3ce44e5cf84cc22111530961f4d2a15f9",
  ]
  nullable = false
}

variable "description" {
  description = "Public description of this repository."
  type        = string
  default     = ""
  nullable    = false
}

variable "environments" {
  description = "Main-only environments, except nonprod when the private internal CI policy is selected."
  type        = set(string)
  default     = ["prod"]
  nullable    = false
}

variable "internal_workflows" {
  description = "Opt a private repository into branch-wide nonprod workflows, protected prod and no fork PR workflows. Pair with the internal workflow context."
  type        = bool
  default     = false
  nullable    = false

  validation {
    condition = !var.internal_workflows || (
      var.visibility == "private" && var.main_branch == "main" &&
      var.environments == toset(["nonprod", "prod"])
    )
    error_message = "Internal CI requires a private repository, protected main, and exactly nonprod and prod environments."
  }
}

variable "factory_automatic_label" {
  description = "Manage the standard factory-automatic label; does not configure an Amp spawner."
  type        = bool
  default     = true
  nullable    = false
}

variable "has_issues" {
  description = "Whether to enable the repository issue tracker."
  type        = bool
  default     = true
  nullable    = false
}

variable "labels" {
  description = "Labels managed individually by name; caller values override Factory defaults. Other repository labels remain unmanaged."
  type = map(object({
    color       = string
    description = optional(string, "")
  }))
  default  = {}
  nullable = false

  validation {
    condition     = alltrue([for label in var.labels : can(regex("^[0-9A-Fa-f]{6}$", label.color))])
    error_message = "Label colors must be six hexadecimal digits without a leading #."
  }
}

variable "main_branch" {
  description = "Existing branch to protect and permit in environments."
  type        = string
  default     = "main"
  nullable    = false
}

variable "members" {
  description = "Repository writers, excluding owners; no protected deployment eligibility."
  type        = set(string)
  default     = []
  nullable    = false

  validation {
    condition = alltrue([for name in var.members :
      can(regex("^[A-Za-z0-9][A-Za-z0-9-]*$", name)) &&
      !contains([for owner in var.owners : lower(owner)], lower(name))
    ])
    error_message = "Supply valid GitHub member usernames distinct from owners, ignoring case."
  }
}

variable "owners" {
  description = "Project owner usernames whose immutable IDs are available for caller-managed access."
  type        = set(string)
  nullable    = false

  validation {
    condition     = length(var.owners) > 0 && alltrue([for name in var.owners : can(regex("^[A-Za-z0-9][A-Za-z0-9-]*$", name))])
    error_message = "Supply at least one valid GitHub owner username."
  }
}

variable "repo_name" {
  description = "Repository name without its owner; the caller configures the provider owner."
  type        = string
  nullable    = false
}

variable "required_checks" {
  description = "Exact required check contexts emitted by the caller's workflows."
  type        = set(string)
  default     = ["All"]
  nullable    = false
}

variable "visibility" {
  description = "Repository visibility chosen by the caller."
  type        = string
  nullable    = false

  validation {
    condition     = contains(["public", "private", "internal"], var.visibility)
    error_message = "Use public, private, or internal."
  }
}
