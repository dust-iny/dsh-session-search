/**
 * dsh-session-search — host half.
 *
 * The feature lives entirely in the Web UI (a find bar plus CSS Custom Highlight
 * ranges over the rendered transcript), so this half only has to mount cleanly:
 * a bundle row needs a resolvable package entry, and a throw here would fail the
 * whole plugin tree at boot. Keep it inert.
 *
 * @module dsh-session-search
 */

export const name = 'dsh-session-search'

// No host service is required; declaring one as a hard dependency would delay
// `apply` until it appears.
export const inject = []

export function apply() {}
