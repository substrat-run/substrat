import { useCallback, useEffect, useRef, useState } from 'react';
import type { Scope } from '@substrat-run/contracts';
import { runOneByOne, type ScopeRun, type ScopeStep } from './scope-run';

export interface ScopeRuns {
  /** The run on screen: under way, or finished and not yet closed. */
  run: ScopeRun | null;
  start: (verb: ScopeRun['verb'], scopes: readonly Scope[], step: ScopeStep) => void;
  /** Finish the scope under way, and start no other. */
  stop: () => void;
  close: () => void;
}

/**
 * The console's one run over scopes. Held by `App`, so it goes on while the operator works in another
 * view. The calls are this tab's: closing it starts nothing more, so the browser asks first.
 */
export function useScopeRun(onSettled: () => void): ScopeRuns {
  const [run, setRun] = useState<ScopeRun | null>(null);
  const busy = useRef(false);
  const stopping = useRef(false);
  const settled = useRef(onSettled);
  settled.current = onSettled;

  const start = useCallback((verb: ScopeRun['verb'], scopes: readonly Scope[], step: ScopeStep) => {
    if (busy.current || scopes.length === 0) return;
    busy.current = true;
    stopping.current = false;
    setRun({ id: Date.now(), verb, items: scopes.map((scope) => ({ scope, state: 'waiting' })), running: true, stopping: false });
    void runOneByOne(scopes, step, {
      stopped: () => stopping.current,
      update: (index, next) =>
        setRun((prev) => prev && { ...prev, items: prev.items.map((item, i) => (i === index ? { ...item, ...next } : item)) }),
    }).finally(() => {
      busy.current = false;
      setRun((prev) => prev && { ...prev, running: false, stopping: false });
      settled.current();
    });
  }, []);

  const stop = useCallback(() => {
    stopping.current = true;
    setRun((prev) => prev && { ...prev, stopping: true });
  }, []);
  const close = useCallback(() => setRun((prev) => (prev?.running ? prev : null)), []);

  const running = run?.running ?? false;
  useEffect(() => {
    if (!running) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [running]);

  return { run, start, stop, close };
}
