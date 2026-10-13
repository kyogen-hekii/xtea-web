import type { ModelScript } from '@xtea/model';

/** EventP is an event set (native XEAF uses comma; Web drafts also used semicolon).
 * Native XFScript treats empty requested EventR as a wildcard. BR/empty and
 * AC/AU/AD/empty are the native wildcard calls we dispatch; Web-authored
 * AR/empty and BC/BU/BD/empty are exact-phase compatibility extensions.
 * Never use a wildcard to replay already visited reference stages. */
export function matchesRuleEvent(
  script: ModelScript,
  event: string,
  phase: string,
  nativeWildcard = false,
): boolean {
  return (
    script.attributes.Hold !== 'T' &&
    script.event
      .split(/[,;]/)
      .some((part) => event.split(/[,;]/).some((requested) => requested.trim() === part.trim())) &&
    (!phase && (nativeWildcard || event === 'BR' || /^A[CDU]$/.test(event))
      ? true
      : script.phase === phase)
  );
}

export function hasRuleEvent(script: ModelScript, event: string): boolean {
  return (
    script.attributes.Hold !== 'T' &&
    script.event
      .split(/[,;]/)
      .some((part) => event.split(/[,;]/).some((requested) => requested.trim() === part.trim()))
  );
}

/** Diagnose only requested events. Held definitions remain inert until release. */
export function unsupportedRulePhase(
  scripts: ModelScript[],
  events: string,
  phases: string[],
): string | undefined {
  return scripts.find((script) => hasRuleEvent(script, events) && !phases.includes(script.phase))
    ?.phase;
}
