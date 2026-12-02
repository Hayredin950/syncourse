/**
 * The assistant's real daily budgets, read from the environment in one place.
 *
 * The premium page advertises these numbers and the assistant enforces them.
 * Keeping the read here means a page can never promise a quota the API does
 * not honour, and the fallbacks are the shipped defaults rather than a second
 * set of literals.
 */
export interface AssistantCaps {
  free: number;
  member: number;
  premium: number;
}

function read(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : fallback;
}

/** Anonymous visitors get the `free` cap; any signed-in account gets `member`. */
export function assistantDailyCaps(): AssistantCaps {
  return {
    free: read('ASSISTANT_DAILY_ANON', 25),
    member: read('ASSISTANT_DAILY_USER', 150),
    premium: read('ASSISTANT_DAILY_PREMIUM', 1000),
  };
}
