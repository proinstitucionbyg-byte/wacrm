import { describe, expect, it, vi } from 'vitest';
import { createCoalescedRefresh } from './coalesced-refresh';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('Inbox refresh while reconnecting', () => {
  it('finishes the current history pass and coalesces repeated refreshes', async () => {
    const first = deferred(), second = deferred();
    const refresh = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const queue = createCoalescedRefresh(refresh);
    const done = queue.request();
    await Promise.resolve();
    for (let i = 0; i < 20; i++) expect(queue.request()).toBe(done);
    expect(refresh).toHaveBeenCalledTimes(1);
    first.resolve();
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledTimes(2);
    second.resolve();
    await done;
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('does not run queued work after leaving the Inbox', async () => {
    const first = deferred();
    const refresh = vi.fn(() => first.promise);
    const queue = createCoalescedRefresh(refresh);
    const done = queue.request();
    await Promise.resolve();
    queue.request();
    queue.dispose();
    first.resolve();
    await done;
    await queue.request();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('allows a fresh attempt after an error', async () => {
    const refresh = vi.fn().mockRejectedValueOnce(Error('network')).mockResolvedValue(undefined);
    const queue = createCoalescedRefresh(refresh);
    await expect(queue.request()).rejects.toThrow('network');
    await queue.request();
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});
