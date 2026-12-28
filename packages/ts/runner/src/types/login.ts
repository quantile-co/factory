/** What a login grants: a keychain stores act with and the provider's secrets. */
export interface Login {
  readonly keychain: string;
  /** A secret the provider stores, such as the cache signing key. */
  readonly reveal: (object: string) => string;
}
