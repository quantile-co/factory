# Project configuration contract

## Operator settings

Use the consuming repository's pinned shell and deployment procedures. These
settings describe the current Factory contract; verify the consumer's configuration.
A source change, successful Check or Plan never authorizes a deployment.

| Setting | Value and purpose |
| --- | --- |
| `GH_REPO` | Verified `owner/repo` for the GitHub CLI; not a basename or numeric ID. |
| `TF_DIR` | Reviewed Terraform root path: `tf/infrastructure` for Factory, or the consumer's selected root. |
| `TF_LAYER` | Offered workflow layer: `infrastructure` or `application`; passed as `tf_layer`. |
| `GCP_WIF_POOL` | Trusted `projects/NUMBER/locations/global/workloadIdentityPools/POOL` resource path. |
| `GCP_WIF_PROVIDER` | Trusted pool path followed by `/providers/PROVIDER`, used by CI authentication. |
| `GH_PLAN_REF` | One complete `RUN_ID/ATTEMPT/GENERATION` value from [private CLI review](saved-plan-review.md) of the successful Plan; three positive decimal integers without leading zeros. |

The concrete Terraform root owns reviewed `project_owners` and `project_members`
locals. They are source configuration, not CLI/environment inputs or Actions
owner rosters. WIF values remain Actions configuration variables; Day Zero supplies
WIF at runtime before CI exists. `GH_REPO`, `TF_DIR`, `TF_LAYER` and `GH_PLAN_REF`
are procedure inputs, not additional standing repository variables. The workflow
bridges `gh_plan_ref` through a step-local `GH_PLAN_REF` variable before passing
it as a quoted `--gh-plan-ref` argument. Trusted repository variables go directly
to `--gcp-tf-state-bucket` and `--gcp-wif-pool`. Only the credential uses Commander
`.env()`; the plan-reference bridge keeps input data out of shell source. Native Actions repository/run/attempt IDs,
runner scratch and summary paths are read directly, not repeated as CLI flags.
Shared templates offer both layer jobs; `tf_layer` selects one per dispatch and
is passed as `--tf-layer` to the repository's pnpm task/app. That repository maps
the layer internally to its directory and existing backend prefix. Shared YAML
contains neither directory nor backend-prefix arguments. Set
`github.workflows.layers` to the supported subset. Factory selects Infrastructure
only, mapped by its app to `tf/infrastructure`, with the source target
`factory/prod/infrastructure`. Existing backend prefixes are independent of the GitHub environment. The historical prefixes follow
`<repository-name>/<environment>/<tf-layer>`, preserving dots in repository names.
Changing an existing prefix requires a separately approved same-lineage state
migration before activating its new source mapping; never initialize an empty
backend as a replacement. Plan and Apply must select the same layer.

A synthetic owner-roster example, not identities to deploy:

```json
[{"gcp_email":"owner@example.com","gh_username":"example-owner"}]
```

Confirm every pairing. Emails and usernames must each be unique across owners
and members, ignoring case. Do not infer usernames from emails. Preserve spelling
for existing Terraform instance keys.

### Credentials stay separate

`GH_REPO_TOKEN` is the repository-scoped provider credential. Use this same name
for the protected environment secret, workflow environment and Commander `.env()`
option (`--gh-repo-token`). Workflows prefer environment-based credentials; users
may choose flags. Only the provider subprocess receives the internal native
`GITHUB_TOKEN` and `REST_API_BEARER` mappings. The storage subprocess receives
neither. Keep organization credentials distinct as `GH_ORG_TOKEN` or an
organization-qualified name such as `GH_QUANTILE_CO_ORG_TOKEN`; do not combine
privileges to standardize names. The operator's GitHub CLI login remains separate.
`CACHIX_AUTH_TOKEN` remains a separate workflow secret for Cachix consumers. Google CLI login, ADC
and CI WIF are distinct authentication contexts. Keep credentials out of Git,
persistent Terraform inputs, Nix values and public logs.

Factory additionally selects `github.workflows.hindsight = true`. Its separately
approved `main` secret `HINDSIGHT_API_TOKEN` is explicitly mapped by the repository
app to `TF_VAR_hindsight_api_token` only for provider subprocesses. This variable
is sensitive **and ephemeral**, used only by `restful.hindsight`; it must be
resupplied for every Plan and saved Apply and is never saved in plans or state.
Do not replace it with an ordinary sensitive input. The separate GitHub credential
mapping is unchanged; storage subprocesses receive neither credential.

### CI admission and environment selection

Factory selects `github.workflows.context = "public"` (the default). Check / All
runs on ordinary PRs and pushes including main. Test is a manual main check.
Neither requests an environment, reusable secrets, OIDC or a persistent volume.
They use runner-local caches and signed public Nix substitutions. Approval is
permission to run the reviewed revision, not permission to release credentials.

Before enabling runners, enforce the following **outside workflow YAML**:

- GitHub: require approval for **all outside contributors** on public fork PRs
  (the repository module declares `all_external_contributors`). A maintainer
  reviews the revision, including workflow changes, before runner allocation.
  Keep ordinary PR triggers; never check out PR code in a privileged base event.
  GitHub permits users with write access to approve: limit write access to
  trusted contributors and approvers. Same-repo pushes are not fork PRs and
  do not get fork approval.
- The public runner workspace, including protected jobs, may enroll only as
  `tag:untrusted`, regardless of runner profile or integration label. Restrict
  reachable services to approved HTTPS operations and enforce application auth.
  No general private network, admin interfaces or cloud deployment identity for
  ordinary jobs. Restrict runner groups, instance credentials and persistent
  cache access server-side; do not share writable storage between public checks
  and protected jobs. Omitting a mount or setting a client flag is not isolation.
- Internal private repositories opt into `context = "internal"`. Pair it with
  `internal_ci = true` in the GitHub module. Disable fork PR workflows at the
  enforcing org/repo scope. Ordinary checks select no environment; the `main`
  deployment environment permits only the protected main **branch**, not a tag. Review effective
  environment rules (including unmanaged patterns), runner access and secret
  visibility before adopting a pin. A workflow cannot enforce these by itself.
- Move reusable credentials to the environments of their actual readers; remove
  or exclude overlapping repository and organization copies. Otherwise a changed
  branch workflow can request them. Qualify GitHub admission, cache isolation,
  network grants and protected deployment federation separately. A rendered
  workflow is not evidence that a platform policy has taken effect.

Factory workflow credential inventory (source readers and **target** scope,
not a live secret listing):

| Job | Token or secrets | Nonsecret Actions variables | Target scope |
| --- | --- | --- | --- |
| Check / All, Test | Ephemeral read-only checkout token; no Actions secrets | None | No environment |
| Code Quality | Ephemeral GitHub token: read findings, write the tracking issue | None | Main branch; no environment |
| Build | `NPM_TOKEN` (release), `TURBO_TOKEN` and `CACHIX_AUTH_TOKEN` (cache clients) | None | Protected `main` |
| Plan, Apply | GitHub OIDC for cloud auth, `GH_REPO_TOKEN` and `HINDSIGHT_API_TOKEN` (providers), `CACHIX_AUTH_TOKEN` (cache client) | `GCP_PROJECT_ID`, `GCP_WIF_PROVIDER`, `GCP_TF_STATE_BUCKET`, `GCP_WIF_POOL` | Protected `main` |

At migration, check **effective** organization visibility, repository duplicates
and environment bindings by name. Restrict upstream cache grants as well as
GitHub secret visibility. Do not trust a public-check cache in a privileged job
(including Actions caches, which use runtime tokens, not `contents: write`).
The alternate Namespace signer is not a Factory Check/Test dependency; review
signing authority separately from storage writers. Do not introduce runner
secrets for inference, telemetry or memory in public checks.

After separate platform review, qualify with a harmless, reviewed revision:
verify the outside run waits with no runner allocated, then runs as untrusted
and a new revision needs admission again. Verify internal forks cannot start,
branch and main Check / All succeed in the intended context, and a non-main
privileged dispatch fails. Verify approved service operations and signed cache
reads, denial of unrelated destinations, deployment and shared cache writes,
and that protected jobs cannot restore public-check outputs. Do not infer any
of these platform outcomes from a local render or a green trusted-main check.

### Namespace Nix cache

Select `github.workflows.nixCache = "namespace"` to replace Cachix in trusted
main Build/Plan/Apply jobs. Export `nixcache` from the consumer flake and select
`factory.nixcache.package` and Nixpkgs `namespace-cli` in its development shell.
Check and Test never receive the Nix signing key.
Public Factory continues to use Cachix by default.
The consumer GitHub TypeScript app pins the published Namespace npm package.
In `github:build`, `github:plan` and `github:apply`, `withNixCache` wraps
the existing tasks: start the proxy after frozen dependency
installation, publish on success and always clean up within the same job step.
The inline local shell hook is independent of npm and retains local authentication,
workspace and trust checks. No extra npm-artifact pin in Nix is required.
Use `namespace:nixcache:proxy` and `namespace:nixcache:publish` for cache aliases.

The proxy uses `nsc login` locally; CI needs credentials authorized for the blob
namespace. Restricted instance credentials returned HTTP 403 in qualification,
and Namespace rejected `blobs:read`/`blobs:write` in revokable tokens. Confirm a
supported scoped-authentication flow before provisioning; never substitute broad
tokens or widen runner profiles implicitly. Verify workspace identity before
access. Keep runner profiles Restricted and
existing main-only volume commits; blob-cache authorization is separate.
Local client flags do not turn a broad credential into a server-enforced reader.
Never expose a writer proxy or its local cache directory to untrusted jobs.

Provision a native Nix signing key through approved secret administration, not
Terraform or Nix values. Trusted publication reads `NIX_CACHE_PRIVATE_KEY` from
an Actions secret; `NIX_CACHE_PUBLIC_KEY` is a nonsecret Actions variable.
Consumers must also trust that public key locally, retain upstream public keys
and `require-sigs = true`. Keep the private key outside the checkout, persisted
volumes and Nix store. Rotate consumer trust if it is compromised.
Source configuration does not authorize key provisioning or production dispatch.

The workflow starts a loopback proxy before entering the shell and publishes
the store with native signed `nix copy` after a successful task, including paths
restored from the volume. Publish only closures safe for that private workspace:
source and configuration paths can be included. Cache credentials, state,
plans and provider data must never enter the Nix store. No management token or
signing key is needed in the setup step. The signing key is supplied only to
publication, checked against the public key, and its temporary file is removed
on success or failure. Publication and key cleanup live in the GitHub TypeScript
library/app, not a shell-script file. The CLI requires native main-ref metadata
and removes the signing secret from the environment of native Nix subprocesses.
Frozen dependency installation does not receive the signing secret. Cleanup stops
the proxy even when the task fails.

For automatic local use, set `nixcache.workspace` to the expected workspace and
`nixcache.publicKey` to its public signing key, then explicitly compose
`nixcache.shellHook` after `files.shellHook`. After `nsc login`, re-enter the shell.
The hook starts or reuses its managed, workspace-scoped `local-only` proxy and
adds it and its public key to effective Nix configuration without removing public
caches or upstream keys. No `.envrc.local` setting or interactive login is needed.
It skips CI and unauthenticated/wrong-workspace sessions, refuses unmanaged
listeners and reports startup failures without preventing shell entry.
`nixcache.port` defaults to 18765; different workspaces need distinct ports.
The first cold flake evaluation precedes the hook and still uses bootstrap caches.

The proxy keeps archives and its PID/binary record beneath the OS user cache
in `nixcache/TENANT/PORT/`; concurrent shell entries serialize startup. Stop the
recorded PID before clearing that directory or replacing a running proxy binary.
A lock left by a forcibly killed setup can be removed only after verifying no
setup is active. Credentials stay in the existing Namespace keychain, never in
this cache. Multi-user installations require administrator trust and a proxy
reachable by the daemon; the hook does not rewrite daemon configuration.
For untrusted clients, an administrator permits the loopback URL with
`extra-trusted-substituters` and adds the public key with
`extra-trusted-public-keys`, retaining `require-sigs = true`, then restarts the
daemon. The hook recognizes this allowlist and sets only the substituter, never
client-side signing trust. Do not grant broad `trusted-users` access just for caching.
`local-only` disables automatic upstream publication, not explicit uploads or
the credential's server permissions.
See [Namespace's Nix integration](https://namespace.so/docs/integrations/nix).

### Turbo cache access

Public Check and Test use local caching only. In internal nonprod, Check may
request remote reads and Test remote writes with a scoped `TURBO_TOKEN`.
Build can use a separately scoped prod token. Client cache modes do not restrict
the token's server-side authority. Do not provision a broad organization token
for ordinary jobs. Keep payloads outside Terraform, Git and Nix; token rotation
and retiring old grants require separate approval.

Local developers use a reader-scoped credential, not a general login token:

```sh
export $(nsc cache turborepo setup --team main --read-only --token /secure/path/reader.json)
pnpm run build
```

Use the correct workspace's token. The setup token is short-lived; rerun setup
when it expires. `--read-only` sets client behavior, not server authorization.
Explicit cache tokens work on Restricted runners; no access-level change is needed.
Do not relax runner access to bypass a failure. Cache only
reproducible build outputs and safe logs, never credentials, state or saved plans.

### Concrete values are not overrides

Factory's `tf/infrastructure/main.tf` holds its approved billing account, parent
folder and bucket location. Billing/folder IDs identify resources; they do not
authorize access or charges. Publishing them still reveals account/hierarchy
metadata. Verify the deployed values and approve publication for each concrete
root; never copy private consumer configuration into public Factory.

Shared workflows and Day Zero do not supply billing/folder environment
variables. Reusable GCP module parameters `billing_account`, `folder_id` and
`tf_state_location` remain configurable for other roots. A new repository chooses
its own approved values; it does not inherit Factory's installation identity.

## Generated identifiers

Do not invent new identifiers for an existing installation. Record generated
project/bucket values as CI variables only after verifying the intended resources.

| Source | Consumer or meaning |
| --- | --- |
| `module.gcp.project_id` → root `gcp_project_id` | `GCP_PROJECT_ID` for CI authentication. |
| `module.gcp.project_number` | Numeric GCP project identity; distinct from its string project ID. |
| `module.gcp.tf_state_bucket` → root `gcp_tf_state_bucket` | `GCP_TF_STATE_BUCKET`, the existing backend and saved-plan bucket. |
| `module.gh.repo_id` → root `gh_repo_id` | Immutable numeric GitHub ID, also passed to GCP as `gh_repo_id`. |
| `module.gh.repo_name` | Repository basename within the configured provider owner. |
| `module.gh.owner_ids` | Owner usernames mapped to immutable GitHub actor IDs. |

`repo_name` is also the GitHub module's basename input. It is not `GH_REPO`.
Retain `tf_state` on the bucket: it identifies purpose, not a transport mechanism.
Keep role qualifiers where multiple projects coexist; do not collapse distinct
project identities merely to shorten names.

## Platform roles and native adapters

The Terraform root owns `local.project_owners` and `local.project_members`. It directly
projects emails into the GCP module and usernames into the GitHub module; there
is no intermediary identity module. Each platform module owns its permissions:

- GitHub owners are looked up for `owner_ids`; the lookup itself grants no
  repository or organization membership. Members receive repository write
  access (`push`), not administration.
- GCP owners receive object-read access only under `plans/` and `builds/`, not state access.
  The GCP module combines `github_repository` (owner ID and full name), `gh_repo_id` and `gh_owner_ids` with the protected workflow path, ref, event and environment. `workflow_principals` exports separate `build`, `plan`, and `apply` maps. Only Apply receives project Owner. Plan can read the backend, manage lock objects and create saved plans. For image Builds, supply the project’s `image_repository` to grant registry upload and create-only receipt publication; Build gets no state access.
  There is no direct human project Owner grant.
- Members receive no added GCP or WIF grants.
  Platform modules reject overlap between owner and member identities.

The workflow CLI neither reads nor forwards owner/member rosters. Terraform
projects the source records directly into its platform modules. YAML has no owner
or triggering-actor list checks; dispatch access follows repository/environment
policy, while the existing WIF/IAM configuration restricts GCP access. Review parses
`GH_PLAN_REF` internally and selects its exact GCS generation; Apply receives the
same reference without replanning. Review and Apply require separate approval.

These grants do not revoke inherited organization, team or GCP permissions.
Review effective access, including collaborator removal when a member leaves
or changes roles. Repository writers remain within the existing branch-protection
and trusted-workflow model.

Use `GH_` / `gh_` and `GCP_` / `gcp_` for unscoped Quantile-owned names. Keep
`TF_VAR_*`, backend arguments and local plan paths inside adapters or exceptional
procedures. Preserve native provider/SDK attributes and variables, including
`repository_id`, `GITHUB_*`, `REST_API_BEARER` and
`GOOGLE_APPLICATION_CREDENTIALS`. Keep `GH_REPO` unset during independent checkout
verification, and explicit repository targets on mutations.

Same-named `STRIPE_API_KEY` or `RESEND_API_KEY` inputs in isolated contexts need
not have equal values or privileges. Qualify credentials only when they coexist;
never combine privileges to simplify names. There is no member GCP/admin-role
override or supported local-production Apply shortcut.

## Tool configuration files

Actionlint, clang-format and clang-tidy use native configuration discovery.
Other wrappers retain explicit paths where they inspect settings or change
working roots. Retained selectors use `<TOOL>_CONFIG_FILE`; upstream-native
names stay unchanged. `PREK_CONFIG_FILE` is shared by the Prek and keep-sorted
adapters. Nix `configFile` options select native templates, not a second policy
registry. Materialize files into their native locations, not runtime `etc/` paths.
