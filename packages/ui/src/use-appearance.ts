import { useSyncExternalStore } from 'react';
import { appearance, type AppearanceState } from './appearance';

/** The appearance in force, re-read when the choice or the system changes. */
export function useAppearance(): AppearanceState {
  const a = appearance();
  return useSyncExternalStore(a.subscribe, a.getState, a.getState);
}
