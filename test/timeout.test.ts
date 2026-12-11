// @vitest-environment node

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fetcher, RequestFailedError, RequestTimeoutError } from '../src';

const mockFetch = vi.mocked(fetch);

function untilAborted(signal?: AbortSignal | null) {
  return new Promise<never>((_, reject) => {
    signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')));
  });
}

describe('timeout', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('throws RequestTimeoutError when no response arrives in time', async () => {
    mockFetch.mockImplementationOnce((_, init) => untilAborted(init?.signal));

    const result = fetcher('/api/slow', { timeout: 1000 }).catch((error) => error);
    await vi.advanceTimersByTimeAsync(1000);
    const error = await result;

    expect(error).toBeInstanceOf(RequestTimeoutError);
    expect(error).toBeInstanceOf(RequestFailedError);
    expect(error.timeout).toBe(1000);
    expect(error.message).toBe('Request timed out after 1000 ms');
  });

  it('times out while the body is still being read', async () => {
    mockFetch.mockImplementationOnce(async (_, init) => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: () => untilAborted(init?.signal),
    }) as unknown as Response);

    const result = fetcher('/api/slow-body', { timeout: 500 }).catch((error) => error);
    await vi.advanceTimersByTimeAsync(500);

    expect(await result).toBeInstanceOf(RequestTimeoutError);
  });

  it('settles at the deadline even while schema validation is pending', async () => {
    const validate = vi.fn(() => new Promise<never>(() => {}));
    const schema = { '~standard': { version: 1, vendor: 'test', validate } } as const;
    mockFetch.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    const onFailure = vi.fn();

    void fetcher('/api/slow-validation', { timeout: 500, schema }).catch(onFailure);
    await vi.advanceTimersByTimeAsync(0);
    expect(validate).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(500);
    expect(onFailure).toHaveBeenCalledWith(expect.any(RequestTimeoutError));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('returns the response and clears the timer when it arrives in time', async () => {
    mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ ok: 1 }), { status: 200 }));

    await expect(fetcher('/api/fast', { timeout: 1000 })).resolves.toEqual({ ok: 1 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('passes the signal to fetch only when a timeout is set', async () => {
    mockFetch.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    await fetcher('/api/plain');
    expect(mockFetch).toHaveBeenLastCalledWith('/api/plain', {});

    mockFetch.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    await fetcher('/api/limited', { timeout: 1000 });
    expect(mockFetch.mock.lastCall?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("keeps the caller's abort apart from the timeout", async () => {
    mockFetch.mockImplementationOnce((_, init) => untilAborted(init?.signal));
    const controller = new AbortController();

    const result = fetcher('/api/slow', { timeout: 1000, signal: controller.signal }).catch((error) => error);
    controller.abort();
    const error = await result;

    expect(error).toBeInstanceOf(RequestFailedError);
    expect(error).not.toBeInstanceOf(RequestTimeoutError);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('preserves the cancellation signal on an input Request', async () => {
    mockFetch.mockImplementationOnce((_, init) => untilAborted(init?.signal));
    const controller = new AbortController();
    const input = new Request('https://example.test/api/slow', { signal: controller.signal });
    const onFailure = vi.fn();

    void fetcher(input, { timeout: 1000 }).catch(onFailure);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);

    expect(mockFetch.mock.lastCall?.[1]?.signal?.aborted).toBe(true);
    expect(onFailure).toHaveBeenCalledWith(expect.any(RequestFailedError));
    expect(onFailure.mock.lastCall?.[0]).not.toBeInstanceOf(RequestTimeoutError);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('lets init.signal override the cancellation signal on an input Request', async () => {
    mockFetch.mockImplementationOnce((_, init) => untilAborted(init?.signal));
    const original = new AbortController();
    const override = new AbortController();
    const input = new Request('https://example.test/api/slow', { signal: original.signal });

    const result = fetcher(input, { timeout: 1000, signal: override.signal }).catch((error) => error);
    original.abort();
    expect(mockFetch.mock.lastCall?.[1]?.signal?.aborted).toBe(false);

    override.abort();
    expect(await result).toBeInstanceOf(RequestFailedError);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts at once when the caller signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();

    const error = await fetcher('/api/slow', { timeout: 1000, signal: controller.signal }).catch((e) => e);

    expect(error).toBeInstanceOf(RequestFailedError);
    expect(error).not.toBeInstanceOf(RequestTimeoutError);
    expect(mockFetch).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
