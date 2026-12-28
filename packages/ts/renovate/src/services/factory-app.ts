// The factory app, which alone may mark commits as Renovate's and update
// main. Renovate's job asks; the app decides.

export interface FactoryApp {
  /** Mark the commits Renovate just made, so their gate needs no owner. */
  readonly mark: (commits: readonly string[]) => Promise<void>;
  /** Fast-forward main to a renovate/batch commit that passed Check. */
  readonly merge: (sha: string) => Promise<void>;
}
