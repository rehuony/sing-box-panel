import type { RuleLine } from '@/api/api-client';
import type { RuleSetIconKey } from '@/constants/rule-set-icons';

export interface LibrarySet {
  /** The key of its name under rules.library. */
  key: string;
  lines: RuleLine[];
  icon: RuleSetIconKey;
}

const site = (name: string): RuleLine => ({ kind: 'list', value: `geosite:${name}` });
const ip = (name: string): RuleLine => ({ kind: 'list', value: `geoip:${name}` });

/**
 * Common rule sets, each made of the lists the panel downloads by name from
 * the community rule lists.
 */
export const RULE_LIBRARY: readonly LibrarySet[] = [
  { key: 'ads', icon: 'shield-ban', lines: [site('category-ads-all')] },
  { key: 'ai', icon: 'openai', lines: [site('openai'), site('anthropic'), site('perplexity')] },
  { key: 'google', icon: 'google', lines: [site('google'), ip('google')] },
  { key: 'youtube', icon: 'youtube', lines: [site('youtube')] },
  { key: 'netflix', icon: 'netflix', lines: [site('netflix'), ip('netflix')] },
  { key: 'disney', icon: 'disney', lines: [site('disney')] },
  { key: 'spotify', icon: 'spotify', lines: [site('spotify')] },
  { key: 'tiktok', icon: 'tiktok', lines: [site('tiktok')] },
  { key: 'telegram', icon: 'telegram', lines: [site('telegram'), ip('telegram')] },
  { key: 'x', icon: 'x', lines: [site('twitter'), ip('twitter')] },
  { key: 'meta', icon: 'meta', lines: [site('facebook'), site('instagram'), ip('facebook')] },
  { key: 'github', icon: 'github', lines: [site('github')] },
  { key: 'microsoft', icon: 'microsoft', lines: [site('microsoft')] },
  { key: 'apple', icon: 'apple', lines: [site('apple')] },
  { key: 'steam', icon: 'steam', lines: [site('steam')] },
  { key: 'crypto', icon: 'bitcoin', lines: [site('category-cryptocurrency')] },
  { key: 'scholar', icon: 'school', lines: [site('category-scholar-!cn')] },
  { key: 'private', icon: 'house', lines: [site('private'), ip('private')] },
  { key: 'china', icon: 'flag', lines: [site('cn'), ip('cn')] },
];
