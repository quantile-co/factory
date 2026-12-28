// GitHub Actions' OIDC tokens for tests: a signing key, the JWKS GitHub
// would publish for it, and tokens signed with it.
import { generateKeyPairSync, type KeyObject, sign } from "node:crypto";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const keyId = "actions-1";
const jwksUrl = "https://token.actions.githubusercontent.com/.well-known/jwks";

/** The time, in seconds, the tokens are current at. */
export const now = 1_800_000_000;

/** The claims GitHub sets on every token; a test adds its own. */
export const actionsClaims = {
  iss: "https://token.actions.githubusercontent.com",
  exp: now + 300,
  nbf: now - 10,
};

const encode = (value: object): string =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

/** A token with `claims`, signed by GitHub Actions unless `key` is given. */
export function actionsToken(
  claims: object,
  // oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- KeyObject is Node's class
  key: KeyObject = privateKey,
): string {
  const unsigned = `${encode({ alg: "RS256", kid: keyId })}.${encode(claims)}`;
  return `${unsigned}.${sign("sha256", Buffer.from(unsigned), key).toString("base64url")}`;
}

/** A key GitHub Actions does not publish. */
export function otherKey(): KeyObject {
  return generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
}

/** `request`, which also answers for GitHub Actions' published keys. */
export function withActionsKeys(request: typeof fetch): typeof fetch {
  return async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    return url === jwksUrl
      ? Response.json({
          keys: [{ ...publicKey.export({ format: "jwk" }), kid: keyId }],
        })
      : request(input, init);
  };
}
