---
name: deploy
description: Plan, privately review, apply or troubleshoot existing Factory-module infrastructure through protected reusable workflows and an exact saved-plan GCS generation. Not a new-installation bootstrap.
---

# Deploy

Read [the configuration contract](references/configuration.md) and
[the full Plan and Apply procedure](references/plan-apply.md). Work from
the consuming repository root in its pinned direnv shell. Read `AGENTS.md`,
`.pi/memory/MEMORY.md`, the current Terraform root, its Factory module
references, the consumer's shell and task scripts, and the pinned caller **and** called workflows.
Use the repository task/app's mapping of the workflow's logical `--tf-layer` as
the reviewed `TF_DIR` for local inspection. Directory and backend-prefix mappings
belong to the repository, not the shared workflow. After a successful Plan,
use [private CLI review](references/saved-plan-review.md) with the approved SHA
and exact run/attempt. No Actions Summary or bucket listing is required.

Before planning, review the concrete root's source-owned repository identity,
paired owners/members, billing account, parent folder and bucket location. Adjust
source only for the intended installation or explicitly reviewed change; runtime
variables do not override these values. Existing-installation edits may change
access or replace resources, so inspect those effects rather than copying defaults.

Skill invocation, a source merge, a green Check or a successful Plan is not
authorization to Apply. Obtain separate approval for each dispatch, credential
operation, state repair or retry. Preserve protected branch and environment restrictions, WIF,
backend locks, shared production concurrency and deletion protection.

For an explicitly authorized recovery operation, use [break-glass](../break-glass/SKILL.md).
Never reseed existing infrastructure or use local Apply to bypass CI. For a
confirmed new installation use [Day Zero](../day-zero-deploy/SKILL.md). Keep
credentials, state, plans and provider payloads out of Git and public logs.

On failure inspect the exact run and affected state before recovery. A failed
or timed-out Apply may have changed resources. Do not replay uncertain writes,
disable locking, cancel another operator's job or widen permissions.
