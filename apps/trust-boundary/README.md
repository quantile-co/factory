# Trust boundary

The owner-released Vercel project from
[#186](https://github.com/quantile-co/factory/issues/186). It holds two GitHub
App private keys and runs two functions:

- `GET /api/renovate-token` returns the `Authorization` header value for the
  `quantile-renovate` app, app ID 6128963: `Basic` credentials for a one-hour
  installation token, which both Git and the GitHub API accept. Only Namespace
  calls it, from the Renovate runner profile's egress policy, so the token
  never reaches the runner. Renovate itself runs with the placeholder
  `RENOVATE_TOKEN=ghs_placeholder`.
- `POST /api/guard` is the guard app's webhook. It posts the `Guard` check on
  every pushed commit and holds a change to a file listed in
  [`guard.ts`](api/_lib/guard.ts) until an organization owner clicks Approve.
  A push skips approval only when every new commit is GitHub-signed, authored
  by `quantile-renovate[bot]`, user ID 366835745, and committed by
  `web-flow`, and leaves Renovate's own configuration alone.

`pnpm run check` runs [`guard-check.ts`](guard-check.ts), which lists the
guarded files changed since `origin/main` as early feedback in local hooks and
`Check`. It never fails, because the deployed guard enforces.

Vercel builds only `factory`'s `production` branch, which only admins update
by signed fast-forward. An owner releases by reviewing the diff since the last
released commit and pushing that same commit to `production`. To undo a bad release,
for example a guard that blocks every commit, roll back in Vercel.

The project sends no telemetry: no Langfuse or ClickStack keys and no
telemetry SDK. It uses only Vercel's own logs and observability, and logs no
token, header, or webhook body.

## Production variables

All are Production-only and sensitive. Vercel stores no other variable.

| Name | Value |
|---|---|
| `RENOVATE_APP_PRIVATE_KEY` | `quantile-renovate` private key file |
| `RENOVATE_ENDPOINT_KEY_SHA256` | `sha256sum` hex digest of the endpoint API key, which Namespace Vault stores |
| `GUARD_APP_ID` | Guard app ID |
| `GUARD_APP_PRIVATE_KEY` | Guard app private key file |
| `GUARD_WEBHOOK_SECRET` | Guard app webhook secret |

## Owner bootstrap

An owner runs these steps in order, from a `factory` checkout's dev shell.
Steps 1 to 4 deploy nothing. Keep the key files out of the repository and
delete them at the end.

### 1. Guard app and Renovate app keys

Create the guard app at
<https://github.com/organizations/quantile-co/settings/apps/new>:

- **Name** `quantile-guard`, **Homepage URL**
  `https://github.com/quantile-co/factory`.
- **Webhook** active, URL
  `https://factory-trust-boundary.vercel.app/api/guard`, secret from
  `openssl rand -hex 32 | tr -d '\n' > guard-webhook-secret`.
- **Repository permissions** `Checks: Read and write` and
  `Contents: Read-only`. **Organization permissions** `Members: Read-only`.
- **Events** Check run, Check suite.
- `Where can this app be installed`: `Only on this account`.

Then generate a private key, and install the app on all `quantile-co`
repositories. Generate a new `quantile-renovate` private key too, so an owner can revoke
the key in Namespace Vault once this path works, and confirm that its
installation covers all repositories.

### 2. Vercel project

Use the CLI, not a dashboard import, which can start a deploy right away.

```bash
vercel project create factory-trust-boundary --scope quantile-co
vercel project update factory-trust-boundary --scope quantile-co \
  --root-directory apps/trust-boundary --no-source-files-outside-root-directory \
  --framework other --node-version 24.x --git-branch production \
  --require-verified-commits --no-github-deployment-events \
  --no-repository-dispatch-events --no-git-pr-comments
p=(--project factory-trust-boundary --scope quantile-co --environment production --sensitive)
vercel env add RENOVATE_APP_PRIVATE_KEY "${p[@]}" < quantile-renovate.private-key.pem
vercel env add GUARD_APP_PRIVATE_KEY "${p[@]}" < quantile-guard.private-key.pem
vercel env add GUARD_WEBHOOK_SECRET "${p[@]}" < guard-webhook-secret
printf %s '<guard app ID>' | vercel env add GUARD_APP_ID "${p[@]}"
openssl rand -hex 32 | tr -d '\n' > renovate-endpoint-key
sha256sum < renovate-endpoint-key | cut -d' ' -f1 | tr -d '\n' |
  vercel env add RENOVATE_ENDPOINT_KEY_SHA256 "${p[@]}"
```

### 3. Git and `production`

Connect Git, which deploys nothing because `vercel.ts` on `main` builds only
`production`. Then protect `production` with the same rulesets as
`quantile.co`: only admins create or update it, by signed fast-forward.

```bash
vercel git connect https://github.com/quantile-co/factory.git \
  --project factory-trust-boundary --scope quantile-co
gh api -X POST repos/quantile-co/factory/rulesets --input - <<'EOF'
{"name": "production-admin-only", "target": "branch", "enforcement": "active",
  "conditions": {"ref_name": {"include": ["refs/heads/production"], "exclude": []}},
  "rules": [{"type": "creation"}, {"type": "update"}],
  "bypass_actors": [{"actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "always"}]}
EOF
gh api -X POST repos/quantile-co/factory/rulesets --input - <<'EOF'
{"name": "protect-production", "target": "branch", "enforcement": "active",
  "conditions": {"ref_name": {"include": ["refs/heads/production"], "exclude": []}},
  "rules": [{"type": "deletion"}, {"type": "non_fast_forward"}, {"type": "required_signatures"}],
  "bypass_actors": []}
EOF
```

### 4. First release

Review `apps/trust-boundary` at the `main` commit, then push that commit:

```bash
git fetch origin
git push origin <sha>:refs/heads/production
vercel project inspect factory-trust-boundary --scope quantile-co
```

Check that the production domain is `factory-trust-boundary.vercel.app`, as
the webhook and endpoint URLs assume, and that
`curl -si https://factory-trust-boundary.vercel.app/api/renovate-token`
answers `401`.

### 5. Renovate runner profile

Store the endpoint key in Vault, then create the egress policy from
[`namespace/renovate-egress.json`](namespace/renovate-egress.json) with that
Vault object's ID, and a runner profile that uses it:

```bash
nsc vault add --from_file renovate-endpoint-key \
  --description 'X-API-Key for the trust-boundary Renovate token endpoint (#186)'
jq --arg id '<sec_ ID from vault add>' \
  '.rules[0].inject.from_endpoint.headers[0].value_from.from_secret_id = $id' \
  apps/trust-boundary/namespace/renovate-egress.json > renovate-egress.json
nsc egress policy create --spec_file renovate-egress.json
nsc github profile create --tag renovate-4x8 --machine_type 4x8 \
  --egress_policy TAG --egress_policy_tag renovate \
  --description 'Renovate: egress injects the quantile-renovate token (#186)'
```

Any workflow in a `quantile-co` repository that runs on `renovate-4x8` gets the
token injected, so only `renovate.yaml` uses it. Once Renovate runs on it, an
owner deletes the old Vault object `sec_5usods3q60`, the trust relationship
`tr_g1gl1q271320s` and the old `quantile-renovate` private key.

### 6. Require the guard

Require `Guard` from the guard app next to `All` from GitHub Actions, app
15368, on each repository's `main`, starting with `factory`:

```bash
gh api -X PATCH repos/quantile-co/factory/branches/main/protection/required_status_checks \
  --input - <<'EOF'
{"checks": [{"context": "All", "app_id": 15368}, {"context": "Guard", "app_id": <guard app ID>}]}
EOF
```
