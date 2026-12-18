import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';

import { LatencyChart } from '@/pages/network-page/latency-chart';

const now = Date.parse('2026-12-18T12:00:00Z');
function bucket(start: string, received: number, ms?: number) {
  return { received, round_trip_ms: ms, rounds: 10, sent: 40, start: `2026-12-18T${start}:00Z` };
}

describe('latency chart', () => {
  it('draws a line through measured buckets, broken at a gap, and marks the buckets that lost connections', () => {
    render(
      <LatencyChart
        history={{
          bucket_seconds: 300,
          items: [bucket('11:20', 40, 35), bucket('11:40', 40, 30), bucket('11:45', 30, 50), bucket('11:50', 40, 40), bucket('11:55', 0)],
        }}
        label='Last 24 hours'
        now={now}
      />,
    );
    expect(screen.getByRole('img', { name: 'Last 24 hours: 30 ms – 50 ms' })).toBeInTheDocument();
    const [, line, loss] = [...document.querySelectorAll('path')].map(path => path.getAttribute('d'));
    // 11:20 stands alone before a gap; 11:40, 11:45 and 11:50 run on; 11:45 lost some and 11:55 opened nothing.
    expect(line?.match(/M/g)).toHaveLength(2);
    expect(line?.match(/L/g)).toHaveLength(2);
    expect(loss?.match(/M/g)).toHaveLength(2);
  });

  it('draws nothing for a link that never opened a connection', () => {
    const { container } = render(<LatencyChart history={{ bucket_seconds: 300, items: [bucket('11:40', 0)] }} label='Last 24 hours' now={now} />);
    expect(container).toBeEmptyDOMElement();
  });
});
