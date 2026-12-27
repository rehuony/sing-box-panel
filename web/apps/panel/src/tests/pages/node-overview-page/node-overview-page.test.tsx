import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

import type { TelemetryState } from '@/components/node-workspace';
import type { DashboardStreamSnapshot, MetricsSnapshot } from '@/api/api-client';

import i18n from '@/i18n';
import { CurrentNodeContext } from '@/stores/current-node.store';
import { NodeOverviewPage } from '@/pages/node-overview-page/node-overview-page';
import { createTelemetryStore, TelemetryContext } from '@/components/node-workspace';
import {
  testDashboardSnapshot,
  testMetrics,
  testNode,
  testRuntimeStatus,
} from '@/tests/api/mock-api-client';

afterEach(async () => {
  await i18n.changeLanguage('en');
});

function show({
  dashboard = testDashboardSnapshot,
  metrics = testMetrics,
}: {
  dashboard?: DashboardStreamSnapshot | null;
  metrics?: MetricsSnapshot | null;
} = {}) {
  const telemetry: Partial<TelemetryState> = {
    acceptRuntimeStatus: vi.fn(),
    dashboardError: null,
    dashboardSnapshot: dashboard,
    liveStale: false,
    rates: { downloadBytesPerSecond: null, uploadBytesPerSecond: null },
    runtimeError: null,
    runtimeStatus: testRuntimeStatus,
    snapshot: metrics,
    trafficError: null,
  };
  const store = createTelemetryStore(telemetry);
  render(
    <MemoryRouter>
      <CurrentNodeContext value={testNode}>
        <TelemetryContext value={store}>
          <NodeOverviewPage />
        </TelemetryContext>
      </CurrentNodeContext>
    </MemoryRouter>,
  );
  return store;
}

/** The value and meta line of a key figure, found by its label. */
function figure(label: string) {
  const [value, meta] = screen.getByText(label).closest('div')!.querySelectorAll('dd');
  return { meta: meta!, value: value! };
}

describe('dashboard evidence', () => {
  it('defaults to live peaks, retains them through history refresh, and separates historical averages', () => {
    const store = show({ dashboard: {
      ...testDashboardSnapshot,
      history_24h: {
        ...testDashboardSnapshot.history_24h,
        buckets: [{ ...testDashboardSnapshot.history_24h.buckets[0]!, download_bytes: 300 * 1024 ** 3 }],
      },
    } });
    expect(screen.getByRole('tab', { name: 'Live' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('heading', { name: 'Traffic B/s' })).toBeVisible();
    act(() => store.setState({ liveTail: [{
      at: Date.parse(testDashboardSnapshot.collected_at) + 2000,
      downloadBytesPerSecond: 1024 ** 2, uploadBytesPerSecond: 0, connections: 10,
    }] }));
    expect(screen.getByRole('heading', { name: 'Traffic MB/s' })).toBeVisible();
    act(() => store.setState({ dashboardSnapshot: {
      ...store.getState().dashboardSnapshot!,
      persisted_through: new Date(Date.parse(testDashboardSnapshot.collected_at) + 4000).toISOString(),
    } }));
    expect(screen.getByRole('heading', { name: 'Traffic MB/s' })).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: '24h' }));
    expect(screen.getByRole('heading', { name: 'Traffic GB/s' })).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: '1h' }));
    expect(screen.getByRole('heading', { name: 'Traffic B/s' })).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: 'Live' }));
    expect(screen.getByRole('heading', { name: 'Traffic MB/s' })).toBeVisible();
  });

  it('uses live metrics readiness independently of history readiness', () => {
    const store = show({ dashboard: null, metrics: null });
    const traffic = within(screen.getByRole('tabpanel'));
    expect(traffic.getByText('Waiting for live samples…')).toBeVisible();
    act(() => store.setState({ snapshot: testMetrics }));
    expect(traffic.queryByText('Waiting for live samples…')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '1h' }));
    expect(within(screen.getByRole('tabpanel')).getByText('Loading matching history…')).toBeVisible();
  });

  it('shows host metrics and recorded usage while live collection is unavailable', () => {
    show({ metrics: {
      ...testMetrics,
      available: false,
      reason_code: 'process_only',
      monitoring_tier: 'process_only',
      host: {
        sampled_at: new Date().toISOString(), cpu_count: 2, cpu_percent: 12.8,
        load_one: 0.1, memory_total: 1000, memory_used: 500, disk_total: 2000, disk_used: 500,
      },
    } });
    expect(screen.getByText('12.8%')).toBeVisible();
    expect(screen.getByText('6 KB')).toBeVisible();
  });

  it('never replaces missing host readings with core process samples', () => {
    show();
    const card = figure('Host memory');
    expect(card.value).toHaveTextContent('—');
  });

  it('shows used traffic against infinity when quota is not configured', () => {
    show();
    const card = figure('Period traffic');
    expect(card.value).toHaveTextContent('6 KB');
    expect(card.meta).toHaveTextContent('0 / ∞ GiB');
  });

  it('keeps usage unknown until the first successful metrics response', () => {
    show({ metrics: null });
    const card = figure('Period traffic');
    expect(card.value).toHaveTextContent('Usage unknown');
  });

  it('shows zero recorded usage for an empty period', () => {
    show({ metrics: { ...testMetrics, available: false,
      current_traffic_period: { ...testMetrics.current_traffic_period, inbound_bytes: 0, outbound_bytes: 0 },
    } });
    const card = figure('Period traffic');
    expect(card.value).toHaveTextContent('0 B');
    expect(card.meta).toHaveTextContent('0 / ∞ GiB');
  });

  it('preserves recorded usage and quota when collection is stale', () => {
    show({ metrics: { ...testMetrics, available: false, reason_code: 'stale_collector_sample', quota_bytes: 12_288 } });
    const card = figure('Period traffic');
    expect(card.value).toHaveTextContent('6 KB');
    expect(card.meta).toHaveTextContent('Used 50.0% · quota 12 KB');
  });

  it('keeps the configured finite quota presentation', () => {
    show({ metrics: { ...testMetrics, quota_bytes: 12_288 } });
    const card = figure('Period traffic');
    expect(card.meta).toHaveTextContent('Used 50.0% · quota 12 KB');
  });

  it('anchors timeline ticks and accessible intervals to the snapshot until a new snapshot arrives', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 9, 17, 12));
    const end = new Date(2026, 9, 16, 17, 6).getTime();
    const dashboard = { ...testDashboardSnapshot, collected_at: new Date(end).toISOString() };
    const store = show({ dashboard });
    const card = screen.getByRole('heading', { name: 'Runtime timeline' }).closest('section')!;
    const expectedTicks = Array.from({ length: 5 }, (_, index) => (
      new Date(end - (24 - 6 * index) * 3_600_000).toISOString()
    ));
    expect(Array.from(card.querySelectorAll('time'), time => time.dateTime)).toEqual(expectedTicks);
    // The marks count back from the snapshot; their times stay exact for assistive technology.
    expect(card.querySelector('time')).toHaveTextContent('-24h');
    expect(card.querySelectorAll('time')[4]).toHaveTextContent('now');

    const timeline = within(card).getByRole('group', { name: 'Observed runtime state across the selected range' });
    const acrossMidnight = within(timeline).getByRole('button', { name: /10\/15.*23:36.*10\/16.*00:06.*running/ });
    // The cells name themselves but take no Tab stop; the pointer shows each one's interval.
    expect(acrossMidnight).toHaveAttribute('tabindex', '-1');
    await userEvent.hover(acrossMidnight);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(acrossMidnight.getAttribute('aria-label')!);
    await userEvent.unhover(acrossMidnight);

    vi.setSystemTime(new Date(2026, 9, 18, 12));
    act(() => store.setState({ dashboardSnapshot: { ...dashboard } }));
    expect(Array.from(card.querySelectorAll('time'), time => time.dateTime)).toEqual(expectedTicks);
    act(() => store.setState({ dashboardSnapshot: {
      ...dashboard, collected_at: new Date(end + 3_600_000).toISOString(),
    } }));
    expect(Array.from(card.querySelectorAll('time'), time => time.dateTime)).toEqual(
      expectedTicks.map(value => new Date(Date.parse(value) + 3_600_000).toISOString()),
    );
  });
});
