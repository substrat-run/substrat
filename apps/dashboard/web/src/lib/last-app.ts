/**
 * The app each team's reader looked at last, so the menu's Logs opens it. Kept in this
 * browser only, ids and nothing else, and dropped on sign-out. It decides which page is
 * opened and never what may be read: that is the server's answer, as for any link.
 */
export const LAST_APP_KEY = 'substrat.dash.last-app.v1';

function read(): Record<string, string> {
  try {
    const value: unknown = JSON.parse(globalThis.localStorage?.getItem(LAST_APP_KEY) ?? '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function write(next: Record<string, string>): void {
  try {
    globalThis.localStorage?.setItem(LAST_APP_KEY, JSON.stringify(next));
  } catch {
    // Blocked or full storage only costs the shortcut.
  }
}

export function rememberedApp(teamId: string): string | null {
  const all = read();
  return Object.hasOwn(all, teamId) && typeof all[teamId] === 'string' ? all[teamId]! : null;
}

export function rememberApp(teamId: string, scopeId: string): void {
  write({ ...read(), [teamId]: scopeId });
}

export function forgetApp(teamId: string, scopeId: string): void {
  const all = read();
  if (all[teamId] !== scopeId) return;
  delete all[teamId];
  write(all);
}

export function clearRememberedApps(): void {
  try {
    globalThis.localStorage?.removeItem(LAST_APP_KEY);
  } catch {
    // Nothing was stored that could be read back.
  }
}
