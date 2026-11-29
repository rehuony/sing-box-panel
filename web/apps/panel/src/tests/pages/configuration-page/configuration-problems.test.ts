import i18n from 'i18next';
import { describe, expect, it } from 'vitest';

import '@/i18n';
import { configurationSchemas } from '@/tests/fixtures/configuration-schemas';
import { parseCanonicalDraft } from '@/pages/configuration-page/use-canonical-configuration';
import { schemaProblems, summarizeProblems } from '@/pages/configuration-page/configuration-problems';

const root = configurationSchemas['1.14'];

describe('schemaProblems', () => {
  it('finds the limits a draft breaks in the branch its entries name', () => {
    const draft = parseCanonicalDraft(JSON.stringify({
      log: { level: 'loud' },
      inbounds: [{ type: 'hysteria2', tag: 'hy2', listen_port: 70000, idle_timeout: 'soon', up_mbps: 100 }],
    }));
    expect(schemaProblems(root, root, draft)).toEqual([
      { pointer: '/log/level', kind: 'enum' },
      { pointer: '/inbounds/0/listen_port', kind: 'range', minimum: 0, maximum: 65535 },
      { pointer: '/inbounds/0/idle_timeout', kind: 'duration' },
    ]);
  });

  it('accepts values within the limits, including large numbers kept exactly', () => {
    const draft = parseCanonicalDraft('{"inbounds":[{"type":"hysteria2","tag":"hy2","listen_port":443,"idle_timeout":"30s","up_mbps":900719925474099312345}]}');
    expect(schemaProblems(root, root, draft)).toEqual([]);
  });

  it('names the field in a refusal', () => {
    const problems = [{ pointer: '/inbounds/0/listen_port', kind: 'range', minimum: 0, maximum: 65535 }] as const;
    expect(summarizeProblems(problems, i18n.t, 'en')).toBe('Listen port must be between 0 and 65535');
  });
});
