import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("supports multiple GCP projects sharing GitHub identities without a GitHub provider", () => {
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const work = mkdtempSync(join(tmpdir(), "gcp-consumer-"));
  try {
    writeFileSync(
      join(work, "main.tf"),
      ["dev", "non_prod"]
        .map(
          (name) => `
module "${name}" {
  source = ${JSON.stringify(moduleDir)}
  project_prefix = "fixture-${name.replaceAll("_", "-")}"
  folder_id = "123456789"
  owners = ["operator@example.com"]
  billing_account = "AAAAAA-BBBBBB-CCCCCC"
  wif_pool = "projects/123456789/locations/global/workloadIdentityPools/fixture"
  github_repository = { owner_id = "111", full_name = "fixture/example" }
  gh_repo_id = "123456789"
  gh_owner_ids = { fixture-operator = "987654321" }
}
output "${name}_project_number" {
  value = module.${name}.project_number
}
`,
        )
        .join("\n"),
    );
    // Init may prune unrelated providers from this temporary copy of the root lockfile.
    copyFileSync(
      resolve(moduleDir, "../../../infrastructure/.terraform.lock.hcl"),
      join(work, ".terraform.lock.hcl"),
    );
    mkdirSync(join(work, "tests"));
    writeFileSync(
      join(work, "tests/owners.tftest.hcl"),
      `
mock_provider "google" {}
mock_provider "random" {
  mock_resource "random_id" {
    defaults = { hex = "abcd" }
  }
}
run "owners_with_members" {
  command = plan
  module { source = ${JSON.stringify(moduleDir)} }
  variables {
    project_prefix = "fixture"
    folder_id = "123456789"
    owners = ["operator@example.com"]
    members = ["member@example.com"]
    image_repository = { name = "images", location = "us-central1" }
    billing_account = "AAAAAA-BBBBBB-CCCCCC"
    wif_pool = "projects/123456789/locations/global/workloadIdentityPools/fixture"
    github_repository = { owner_id = "111", full_name = "fixture/example" }
    gh_repo_id = "123456789"
    gh_owner_ids = { fixture-operator = "987654321" }
  }
  assert {
    condition = (
      toset(keys(google_storage_bucket_iam_member.plan_reader)) == toset(["operator@example.com"]) &&
      google_storage_bucket_iam_member.plan_reader["operator@example.com"].member == "user:operator@example.com" &&
      google_storage_bucket_iam_member.plan_reader["operator@example.com"].role == "roles/storage.objectViewer" &&
      toset(keys(google_project_iam_member.pipeline_owner)) == toset(["fixture-operator"]) &&
      google_project_iam_member.pipeline_owner["fixture-operator"].role == "roles/owner" &&
      google_project_iam_member.pipeline_owner["fixture-operator"].member == output.workflow_principals.apply["fixture-operator"] &&
      google_project_iam_member.plan_viewer["fixture-operator"].member == output.workflow_principals.plan["fixture-operator"] &&
      google_project_iam_member.plan_viewer["fixture-operator/retry"].member == "\${output.workflow_principals.plan["fixture-operator"]}:retry" &&
      google_storage_bucket_iam_member.plan_backend_reader["fixture-operator/retry"].member == output.workflow_principals.plan["fixture-operator/retry"] &&
      google_artifact_registry_repository_iam_member.build_publisher["fixture-operator"].member == output.workflow_principals.build["fixture-operator"] &&
      google_artifact_registry_repository_iam_member.build_publisher["fixture-operator/retry"].member == "\${output.workflow_principals.build["fixture-operator"]}:retry" &&
      google_storage_bucket_iam_member.build_receipt_creator["fixture-operator/retry"].member == output.workflow_principals.build["fixture-operator/retry"] &&
      google_storage_bucket_iam_member.build_receipt_creator["fixture-operator"].role == "roles/storage.objectCreator" &&
      google_storage_bucket_iam_member.plan_backend_reader["fixture-operator"].role == "roles/storage.objectViewer" &&
      google_project_iam_custom_role.backend_policy_reader.permissions == toset(["storage.buckets.getIamPolicy"]) &&
      google_storage_bucket_iam_member.plan_backend_policy["fixture-operator"].member == output.workflow_principals.plan["fixture-operator"] &&
      google_storage_bucket_iam_member.plan_lock["fixture-operator"].member == output.workflow_principals.plan["fixture-operator"] &&
      alltrue([for phase, members in output.workflow_principals :
        members["fixture-operator"] == "principalSet://iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/fixture/attribute.context/111:123456789:987654321:fixture~example~.github~workflows~\${phase}.yaml@refs~heads~main:refs~heads~main:workflow_dispatch:main"
      ])
    )
    error_message = "Members must not change owner-only plan/build readers or protected deploy repository/actor WIF grants."
  }
}
run "overlapping_roles" {
  command = plan
  module { source = ${JSON.stringify(moduleDir)} }
  variables {
    project_prefix = "fixture"
    folder_id = "123456789"
    owners = ["operator@example.com"]
    members = ["Operator@Example.com"]
    billing_account = "AAAAAA-BBBBBB-CCCCCC"
    wif_pool = "projects/123456789/locations/global/workloadIdentityPools/fixture"
    github_repository = { owner_id = "111", full_name = "fixture/example" }
    gh_repo_id = "123456789"
    gh_owner_ids = { fixture-operator = "987654321" }
  }
  expect_failures = [var.members]
}
`,
    );
    mkdirSync(join(work, "providers"));
    // Standalone consumer: only the providers needed for the GCP fixture can be installed.
    const cliConfig = join(work, "tofurc");
    writeFileSync(
      cliConfig,
      'provider_installation {\n  direct {\n    include = ["hashicorp/google", "hashicorp/random"]\n  }\n}\n',
    );
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      TF_CLI_CONFIG_FILE: cliConfig,
      TF_DATA_DIR: join(work, "data"),
      TF_PLUGIN_CACHE_DIR: join(work, "providers"),
    };
    for (const key of Object.keys(env)) {
      if (
        key === "TF_WORKSPACE" ||
        key.startsWith("TF_CLI_ARGS") ||
        key.startsWith("TF_LOG")
      )
        delete env[key];
    }
    execFileSync(
      "tofu",
      [`-chdir=${work}`, "init", "-backend=false", "-input=false"],
      { env, timeout: 120_000, stdio: "pipe" },
    );
    execFileSync("tofu", [`-chdir=${work}`, "validate", "-no-color"], {
      env,
      timeout: 120_000,
      stdio: "pipe",
    });
    execFileSync("tofu", [`-chdir=${work}`, "test", "-no-color"], {
      env,
      timeout: 120_000,
      stdio: "pipe",
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 120_000);

it("rejects unsafe storage, review access and project Owner grants", () => {
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const work = mkdtempSync(join(tmpdir(), "gcp-audit-policy-"));
  try {
    const source = readFileSync(join(moduleDir, "main.tf"), "utf8");
    const file = join(work, "main.tf");
    const check = (text: string) => {
      writeFileSync(file, text);
      const result = spawnSync(
        "conftest",
        [
          "test",
          "--policy",
          moduleDir,
          "--namespace",
          "terraform.project.gcp",
          file,
        ],
        { encoding: "utf8", timeout: 20_000 },
      );
      if (result.error) throw result.error;
      return { status: result.status, output: result.stdout + result.stderr };
    };
    const valid = check(
      `${source}\nresource "random_id" "unrelated" { byte_length = 2 }\n`,
    );
    expect(valid.status, valid.output).toBe(0);
    const ordinaryMain = check(
      source.replace(
        "for_each = local.workflow_principals.apply",
        "for_each = local.workflow_principals.plan",
      ),
    );
    expect(ordinaryMain.status, ordinaryMain.output).toBe(1);
    expect(ordinaryMain.output).toContain("Project administration must retain");
    for (const replacement of [
      'log_type = "ADMIN_READ"',
      'log_type = "DATA_READ"\n    exempted_members = ["user:operator@example.com"]',
    ]) {
      const invalid = check(
        source.replace('log_type = "DATA_READ"', replacement),
      );
      expect(invalid.status, invalid.output).toBe(1);
      expect(invalid.output).toContain("Storage audit logs must cover");
    }
    for (const invalidSource of [
      source.replace("objects/builds/", "objects/"),
      source.replace("objects/builds/", "objects/builds"),
      source.replace("for_each = var.owners", "for_each = var.members"),
      source.replace(
        "create_before_destroy = true",
        "create_before_destroy = false",
      ),
    ]) {
      const invalid = check(invalidSource);
      expect(invalid.status, invalid.output).toBe(1);
      expect(invalid.output).toContain("Reviewers must have read-only access");
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
