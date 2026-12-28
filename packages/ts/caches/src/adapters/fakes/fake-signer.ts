// A Signer for tests: a signature is the key's name and the message, so a
// test can read what was signed. Two fakes with different names are two keys.
import type { Signer } from "../../services/signer.ts";

export class FakeSigner implements Signer {
  readonly #name: string;

  constructor(name = "main-1") {
    this.#name = name;
  }

  digest(data: string | Readonly<Uint8Array>): string {
    return `digest of ${typeof data === "string" ? data : Buffer.from(data).toString("utf8")}`;
  }

  sign(message: string): string {
    return `${this.#name}:${message}`;
  }

  verify(message: string, signature: string): boolean {
    return signature === this.sign(message);
  }
}
