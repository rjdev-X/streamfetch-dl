import pkg from '../package.json' with { type: 'json' };

/** Version of this package, as published. */
export const VERSION: string = pkg.version;

/** Sent to servers we call, so their logs show which client, runtime and platform made the request. */
export function userAgent(): string {
  return `streamfetch-dl/${VERSION} (node/${process.versions.node}; ${process.platform}; ${process.arch})`;
}
