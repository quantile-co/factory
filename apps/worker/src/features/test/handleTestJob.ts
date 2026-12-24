// Test's job: `pnpm run test` with the workflow caches Check's job sets up.
import type { Context } from "../../types.ts";
import { withCaches } from "../check/handleCheckJob.ts";

export async function handleTestJob(context: Context): Promise<void> {
  await withCaches(context, async (env) =>
    context.runner.script("test", env, context.signal),
  );
}
