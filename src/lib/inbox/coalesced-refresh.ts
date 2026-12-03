/** Finish an authorized refresh before running one queued catch-up pass. */
export function createCoalescedRefresh(refresh: () => Promise<void>) {
  let running: Promise<void> | null = null;
  let pending = false;
  let disposed = false;

  return {
    request(): Promise<void> {
      if (disposed) return Promise.resolve();
      pending = true;
      if (!running) {
        running = (async () => {
          // Defer invocation until `running` has been assigned, even if the
          // callback throws synchronously or requests another refresh.
          await Promise.resolve();
          try {
            while (pending && !disposed) {
              pending = false;
              await refresh();
            }
          } finally {
            running = null;
          }
        })();
      }
      return running;
    },
    dispose() {
      disposed = true;
      pending = false;
    },
  };
}
