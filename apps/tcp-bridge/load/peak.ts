/**
 * Peak resident memory of a process over a window, polled once a second. A sampler outlives nothing:
 * every one is in `live` until it is stopped, so a run that stops for any reason (`stopAll`) leaves no
 * timer behind, and a process that has gone away ends its own sampler instead of throwing from a timer.
 */
export class Peak {
  max = 0;
  /** Samplers not stopped yet. */
  static live = new Set<Peak>();
  private t: ReturnType<typeof setInterval>;
  constructor(
    pid: number,
    read: (pid: number) => number,
    everyMs = 1000,
  ) {
    this.t = setInterval(() => {
      try {
        this.max = Math.max(this.max, read(pid));
      } catch {
        // The process is gone (ENOENT on /proc/<pid>/status): what was seen stands, and nothing more is read.
        this.end();
      }
    }, everyMs);
    this.t.unref();
    Peak.live.add(this);
  }
  private end(): void {
    clearInterval(this.t);
    Peak.live.delete(this);
  }
  stop(): number {
    this.end();
    return Math.round(this.max * 10) / 10;
  }
  static stopAll(): void {
    for (const p of [...Peak.live]) p.stop();
  }
}
