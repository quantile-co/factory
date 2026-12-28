// The SpanSource on Node's crypto: random IDs and SHA-256 hashes.
import { createHash, randomBytes } from "node:crypto";
import type { SpanSource } from "../types/turn.ts";

export class NodeSpanSource implements SpanSource {
  id(bytes: number): string {
    return randomBytes(bytes).toString("hex");
  }

  sha256(base64: string): string {
    return createHash("sha256")
      .update(Buffer.from(base64, "base64"))
      .digest("base64");
  }
}
