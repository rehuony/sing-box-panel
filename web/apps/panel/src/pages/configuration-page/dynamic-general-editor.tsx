import type { RJSFSchema } from '@rjsf/utils';
import type { LucideIcon } from 'lucide-react';

import { getSchemaType } from '@rjsf/utils';
import { Fragment, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { Select, SelectContent, SelectGroup, SelectItem, SelectSeparator, SelectTrigger } from '@shared/components/ui/select';
import { Box, Boxes, Clock, FlaskConical, Globe, KeyRound, LogIn, LogOut, Network, Plug, Route, ScrollText, Server, ShieldCheck } from 'lucide-react';

import { useHashTab } from '@/hooks/use-hash-tab';
import { RailCount, RailItem } from '@/components/rail';

import type { CanonicalDraft } from './use-canonical-configuration';
import type { ConfigurationSchemaResolution } from './use-configuration-schema';

import { ConfigurationMark } from './configuration-list';
import { resolvedSchema, schemaProperties } from './schema-ui';
import { ManagedCollectionsEditor } from './managed-collections-editor';
import { ConfigurationSectionEditor } from './configuration-section-editor';
import { formReviewFrom, topKey, useConfigurationReview } from './configuration-review';

interface DynamicGeneralEditorProps {
  disabled?: boolean;
  draft: CanonicalDraft;
  linkedInbound?: string;
  resolution: ConfigurationSchemaResolution;
  onChange: (change: (draft: CanonicalDraft) => CanonicalDraft) => void;
}

const sectionOrder = ['log', 'dns', 'inbounds', 'outbounds', 'route', 'endpoints', 'services', 'ntp', 'certificate', 'certificate_providers', 'http_clients', 'network_namespaces', 'experimental'];
/** The sections a group starts with, after a divider. */
const groupStarts = new Set(['ntp', 'experimental']);
const sectionIcons: Record<string, LucideIcon> = {
  log: ScrollText,
  dns: Globe,
  inbounds: LogIn,
  outbounds: LogOut,
  route: Route,
  endpoints: Plug,
  services: Server,
  ntp: Clock,
  certificate: ShieldCheck,
  certificate_providers: KeyRound,
  http_clients: Network,
  network_namespaces: Boxes,
  experimental: FlaskConical,
};

function label(schema: RJSFSchema, language: string, fallback: string): string {
  const metadata = schema['x-panel'];
  if (metadata !== null && typeof metadata === 'object' && !Array.isArray(metadata)) {
    const labels = (metadata as { label?: Record<string, string> }).label;
    return labels?.[language] ?? labels?.en ?? fallback;
  }
  return fallback;
}

export function DynamicGeneralEditor({
  disabled = false, draft, linkedInbound, onChange, resolution,
}: DynamicGeneralEditorProps) {
  const { i18n, t } = useTranslation();
  const sections = Object.entries(schemaProperties(resolution.schema, resolution.schema))
    .filter(([name]) => name !== '$schema')
    .sort(([left], [right]) => {
      const position = (name: string) => {
        const index = sectionOrder.indexOf(name);
        return index < 0 ? sectionOrder.length : index;
      };
      return position(left) - position(right);
    })
    .map(([name, schema]) => {
      const value = draft[name];
      const list = getSchemaType(resolvedSchema(schema, resolution.schema)) === 'array';
      return {
        name,
        schema,
        icon: sectionIcons[name] ?? Box,
        title: label(schema, i18n.language, t(`configuration.general.labels.${name}`, { defaultValue: name })),
        // A collection counts its entries, as a rail item counts what it holds.
        count: Array.isArray(value) ? value.length : list ? 0 : undefined,
      };
    });
  const [section, setSection] = useHashTab('configuration-visual/', sections.map(({ name }) => name), linkedInbound ? 'inbounds' : sections[0]?.name ?? 'log');
  const current = sections.find(({ name }) => name === section) ?? sections[0];
  const page = useConfigurationReview();
  const review = page === null ? null : formReviewFrom(page, '');
  // A problem the editor shows opens its section, whose editor then opens the field.
  const revealed = page?.reveal ? topKey(page.reveal.pointer, '') : undefined;
  useEffect(() => {
    if (revealed !== undefined) setSection(revealed);
    // The section follows each new reveal, not every change of the hash.
    // eslint-disable-next-line react/exhaustive-deps
  }, [page?.reveal?.nonce]);
  function mark(name: string) {
    if (review === null) return null;
    if (review.problemWithin(`/${name}`)) return <ConfigurationMark kind='problem' />;
    return review.changedAt(`/${name}`) ? <ConfigurationMark kind='changed' /> : null;
  }
  if (current === undefined) return null;
  const CurrentIcon = current.icon;
  return (
    <div className='grid h-full min-h-0 grid-cols-[16rem_minmax(0,1fr)] @max-[40rem]:grid-cols-1 @max-[40rem]:grid-rows-[auto_minmax(0,1fr)]' data-configuration-general>
      {/* The rail scrolls on its own, beside the section, and leaves a phone for the picker. */}
      <ScrollArea className='h-full border-e @max-[40rem]:hidden' contentClassName='px-1.5 py-1'>
        <nav aria-label={t('configuration.general.modules')}>
          <ul className='flex flex-col gap-0.5'>
            {sections.map(({ count, icon: Icon, name, title }) => (
              <Fragment key={name}>
                {groupStarts.has(name) ? <li aria-hidden='true' className='mx-1 my-1 flex-none border-t' /> : null}
                <RailItem
                  current={name === current.name}
                  end={count === undefined ? undefined : <RailCount>{count}</RailCount>}
                  icon={<Icon />}
                  marker={mark(name)}
                  name={title}
                  onClick={() => setSection(name)}
                />
              </Fragment>
            ))}
          </ul>
        </nav>
      </ScrollArea>
      <div className='hidden border-b px-(--configuration-inset) py-2 @max-[40rem]:block'>
        <Select onValueChange={(value) => value && setSection(value)} value={current.name}>
          <SelectTrigger aria-label={t('configuration.general.modules')} className='w-full'>
            <span className='flex min-w-0 items-center gap-2'>
              <CurrentIcon aria-hidden='true' className='size-4 flex-none text-muted-foreground' />
              <span className='truncate'>{current.title}</span>
              {/* Elsewhere on a phone, the picker says another section has problems. */}
              {review !== null && sections.some(({ name }) => name !== current.name && review.problemWithin(`/${name}`)) ? <ConfigurationMark kind='problem' /> : null}
            </span>
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {sections.map(({ icon: Icon, name, title }) => (
                <Fragment key={name}>
                  {groupStarts.has(name) ? <SelectSeparator /> : null}
                  <SelectItem value={name}>
                    <Icon aria-hidden='true' className='text-muted-foreground' />
                    {title}
                    {mark(name)}
                  </SelectItem>
                </Fragment>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>
      <div className='min-h-0 min-w-0' key={current.name}>
        {current.name === 'endpoints' || current.name === 'inbounds' || current.name === 'outbounds' || current.name === 'services'
          ? (
              <ManagedCollectionsEditor
                disabled={disabled} draft={draft} onChange={onChange}
                linkedTag={current.name === 'inbounds' ? linkedInbound : undefined}
                resolution={resolution} selectedCollection={current.name}
              />
            )
          : (
              <ConfigurationSectionEditor
                name={current.name} draft={draft} disabled={disabled} onChange={onChange}
                resolution={resolution} schema={current.schema}
              />
            )}
      </div>
    </div>
  );
}
