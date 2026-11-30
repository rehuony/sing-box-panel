import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useReloadWhileFailed } from '@/hooks/use-reload-while-failed';

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('reading a failed region again', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(document, 'visibilityState');
  });

  it('reads every ten seconds while the read has failed and the page is in view', () => {
    const reload = vi.fn();
    const { rerender } = renderHook(
      ({ failed }) => useReloadWhileFailed(failed ? reload : null),
      { initialProps: { failed: true } },
    );
    act(() => vi.advanceTimersByTime(10_000));
    expect(reload).toHaveBeenCalledTimes(1);

    act(() => setVisibility('hidden'));
    act(() => vi.advanceTimersByTime(30_000));
    expect(reload).toHaveBeenCalledTimes(1);

    act(() => setVisibility('visible'));
    act(() => vi.advanceTimersByTime(10_000));
    expect(reload).toHaveBeenCalledTimes(2);

    rerender({ failed: false });
    act(() => vi.advanceTimersByTime(30_000));
    expect(reload).toHaveBeenCalledTimes(2);
  });
});
