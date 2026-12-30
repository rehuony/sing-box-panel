import { describe, expect, it } from 'vitest';
import userEvent from '@testing-library/user-event';
import { render, screen, within } from '@testing-library/react';

import '@/i18n';
import { LinkRoute } from '@/pages/network-page/link-route';
import { ApiClientProvider } from '@/api/api-client-context';
import { createMockApiClient } from '@/tests/api/mock-api-client';

const carrier = { asn: 4809, latitude: 0, longitude: 0, organization: 'China Telecom Next Carrier' };

describe('link route', () => {
  it('names the network most hops belong to, and traces back from the exit when asked', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient();
    const route = {
      address: '203.0.113.2',
      hops: [
        { received: 3, round_trip_ms: 0.4, sent: 3, ttl: 1, address: '10.0.0.1' },
        { received: 3, round_trip_ms: 21.2, sent: 3, ttl: 2, address: '59.43.0.1', place: carrier },
        { received: 0, sent: 3, ttl: 3 },
        { received: 3, round_trip_ms: 160.5, sent: 3, ttl: 4, address: '59.43.0.9', place: carrier },
      ],
      host: 'us.example',
      node_id: 'hk',
      reached: false,
    };
    client.traceNetworkLink.mockResolvedValueOnce(route).mockResolvedValue({ ...route, geo: { pending: true } });
    render(<ApiClientProvider client={client}><LinkRoute back entry='hk' exit='us' /></ApiClientProvider>);

    expect(await screen.findByText('China Telecom Next Carrier')).toBeInTheDocument();
    const hops = screen.getAllByRole('listitem');
    expect(hops.map(hop => hop.textContent)).toEqual(['110.0.0.10.4', '259.43.0.1AS480921.2', '3——', '459.43.0.9AS4809160.5']);
    expect(within(hops[1]!).getByText('AS4809')).toHaveClass('font-medium');
    expect(screen.getByText('203.0.113.2 did not answer')).toBeInTheDocument();
    expect(client.traceNetworkLink).toHaveBeenCalledWith('hk', 'us', 'out', expect.anything());

    await user.click(screen.getByRole('tab', { name: 'Back' }));
    expect(client.traceNetworkLink).toHaveBeenLastCalledWith('hk', 'us', 'back', expect.anything());
    expect(await screen.findByText('Some route locations are unavailable')).toBeInTheDocument();
    expect(screen.queryByText('China Telecom Next Carrier')).not.toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
  });
});
