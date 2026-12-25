// The version of a build, from the version in package.json and what git says of the checkout.
/** 'v1.2.3 (abc1234)', with + after the number for a dirty tree; 'v1.2.3' without a hash, as outside git. */
export const buildVersion = (version, hash = '', dirty = false) =>
  (hash ? `v${version}${dirty ? '+' : ''} (${hash})` : `v${version}`);
