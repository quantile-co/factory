import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as direnv from "./direnv.ts";
import { registerGateway } from "./gateway.ts";
import * as git from "./git.ts";
import { createHerdr } from "./herdr.ts";
import { registerHindsightStatus } from "./hindsight.ts";
import { traceClassifier } from "./langfuse.ts";
import { registerLatest } from "./latest.ts";
import { selectChild } from "./model.ts";
import { registerPi, verifyChildRuntime } from "./pi.ts";
import * as terminal from "./terminal.ts";
import { registerTracingStatus } from "./tracing-status.ts";

export default function (api: ExtensionAPI) {
  registerGateway(api);
  registerHindsightStatus(api);
  registerLatest(api);
  registerTracingStatus(api);
  registerPi(api, {
    git,
    direnv,
    terminal,
    selectChild,
    traceClassifier,
    verifyChildRuntime,
    herdr: createHerdr({ git }),
  });
}
