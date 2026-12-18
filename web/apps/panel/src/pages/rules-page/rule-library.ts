import type { RuleLine, RuleTarget } from '@/api/api-client';
import type { RuleSetIconKey } from '@/constants/rule-set-icons';

export interface LibrarySet {
  /** The key of its name under rules.library. */
  key: string;
  lines: RuleLine[];
  target: RuleTarget;
  icon: RuleSetIconKey;
}

const site = (name: string): RuleLine => ({ kind: 'list', value: `geosite:${name}` });
const ip = (name: string): RuleLine => ({ kind: 'list', value: `geoip:${name}` });
const auto: RuleTarget = { kind: 'auto' };

/**
 * Common rule sets, each made of the lists the panel downloads by name from
 * the community rule lists: blocking first, then services, then what goes
 * direct, the order a list built from them keeps.
 */
export const RULE_LIBRARY: readonly LibrarySet[] = [
  { key: 'ads', icon: 'shield-ban', lines: [site('category-ads-all')], target: { kind: 'block' } },
  { key: 'ai', icon: 'openai', lines: [site('openai'), site('anthropic'), site('perplexity')], target: auto },
  { key: 'google', icon: 'google', lines: [site('google'), ip('google')], target: auto },
  { key: 'youtube', icon: 'youtube', lines: [site('youtube')], target: auto },
  { key: 'netflix', icon: 'netflix', lines: [site('netflix'), ip('netflix')], target: auto },
  { key: 'disney', icon: 'disney', lines: [site('disney')], target: auto },
  { key: 'spotify', icon: 'spotify', lines: [site('spotify')], target: auto },
  { key: 'tiktok', icon: 'tiktok', lines: [site('tiktok')], target: auto },
  { key: 'telegram', icon: 'telegram', lines: [site('telegram'), ip('telegram')], target: auto },
  { key: 'x', icon: 'x', lines: [site('twitter'), ip('twitter')], target: auto },
  { key: 'meta', icon: 'meta', lines: [site('facebook'), site('instagram'), ip('facebook')], target: auto },
  { key: 'github', icon: 'github', lines: [site('github')], target: auto },
  { key: 'microsoft', icon: 'microsoft', lines: [site('microsoft')], target: auto },
  { key: 'apple', icon: 'apple', lines: [site('apple')], target: auto },
  { key: 'steam', icon: 'steam', lines: [site('steam')], target: auto },
  { key: 'crypto', icon: 'bitcoin', lines: [site('category-cryptocurrency')], target: auto },
  { key: 'scholar', icon: 'school', lines: [site('category-scholar-!cn')], target: auto },
  { key: 'private', icon: 'house', lines: [site('private'), ip('private')], target: { kind: 'direct' } },
  { key: 'china', icon: 'flag', lines: [site('cn'), ip('cn')], target: { kind: 'direct' } },
];
