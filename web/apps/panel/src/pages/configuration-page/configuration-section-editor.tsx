import type { RJSFSchema } from '@rjsf/utils';

import { useState } from 'react';
import { getSchemaType } from '@rjsf/utils';
import { useTranslation } from 'react-i18next';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@shared/components/ui/tabs';

import type { CanonicalDraft } from './use-canonical-configuration';
import type { ConfigurationSchemaResolution } from './use-configuration-schema';

import { ConfigurationMark } from './configuration-list';
import { SchemaSectionForm } from './schema-section-form';
import { resolvedSchema, schemaProperties, uiSchemaFromPanel } from './schema-ui';
import { formReviewFrom, useConfigurationReview, useScopeReveal, within } from './configuration-review';
import { ConfigurationSectionBar, ConfigurationSectionFields, ConfigurationSectionLayout } from './configuration-section-layout';

interface ConfigurationSectionEditorProps {
  name: string;
  disabled: boolean;
  schema: RJSFSchema;
  draft: CanonicalDraft;
  resolution: ConfigurationSchemaResolution;
  onChange: (change: (draft: CanonicalDraft) => CanonicalDraft) => void;
}

const experimentalGroupOrder = ['clash_api', 'v2ray_api', 'cache_file', 'debug'];

/** Group native fields for navigation without changing the stored schema or data. */
export function ConfigurationSectionEditor({
  name, schema, draft, disabled, resolution, onChange,
}: ConfigurationSectionEditorProps) {
  const { t } = useTranslation();
  const properties = schemaProperties(schema, resolution.schema);
  const grouped = name === 'dns'
    ? ['servers', 'rules']
    : name === 'route'
      ? ['rules', 'rule_set']
      : name === 'experimental'
        ? [...experimentalGroupOrder, ...Object.keys(properties).filter(key => !experimentalGroupOrder.includes(key))]
        : [];
  const groups = grouped.filter((key) => properties[key] !== undefined);
  const remaining = Object.fromEntries(Object.entries(properties).filter(([key]) => !groups.includes(key)));
  const record = draft[name] !== null && typeof draft[name] === 'object' && !Array.isArray(draft[name]) ? draft[name] as Record<string, unknown> : {};
  const list = (value: RJSFSchema) => getSchemaType(resolvedSchema(value, resolution.schema)) === 'array';
  const tabs = Object.keys(remaining).length > 0 ? [...groups, 'settings'] : groups;
  const [chosenTab, setChosenTab] = useState(tabs[0]);
  const tab = tabs.includes(chosenTab) ? chosenTab : tabs[0];
  const tabOf = (pointer: string) => groups.find((key) => within(pointer, `/${name}/${key}`)) ?? 'settings';
  // A problem the editor shows opens the tab that holds it.
  useScopeReveal(`/${name}`, (pointer) => setChosenTab(tabOf(pointer)));
  const page = useConfigurationReview();
  const review = page === null ? null : formReviewFrom(page, '');
  function mark(key: string) {
    if (review === null) return null;
    const pointers = key === 'settings' ? Object.keys(remaining).map((field) => `/${name}/${field}`) : [`/${name}/${key}`];
    if (pointers.some(review.problemWithin)) return <ConfigurationMark kind='problem' />;
    return pointers.some(review.changedAt) ? <ConfigurationMark kind='changed' /> : null;
  }

  function form(value: RJSFSchema, data: unknown, pointer: string) {
    const content = <SchemaSectionForm basePointer={pointer} data={data} disabled={disabled} onChange={onChange} resolution={resolution} schema={value} uiSchema={{ ...uiSchemaFromPanel(value, [], resolution.schema, data), 'ui:title': '', 'ui:description': '' }} />;
    return list(value) ? content : <ConfigurationSectionFields>{content}</ConfigurationSectionFields>;
  }
  if (groups.length === 0) {
    // A list adds from its header, so a section without groups needs no bar.
    return <ConfigurationSectionLayout>{form(schema, draft[name], `/${name}`)}</ConfigurationSectionLayout>;
  }
  const settingsSchema = {
    ...resolvedSchema(schema, resolution.schema),
    properties: remaining,
    required: schema.required?.filter((key) => Object.hasOwn(remaining, key)),
  };
  return (
    <Tabs className='h-full min-h-0 gap-0' onValueChange={(value) => setChosenTab(String(value))} value={tab}>
      <ConfigurationSectionLayout
        bar={(
          <ConfigurationSectionBar>
            {/* Narrow, the tabs scroll sideways in their own strip. */}
            <div className='min-w-0 overflow-x-auto [scrollbar-width:none]'>
              <TabsList aria-label={t(`configuration.general.labels.${name}`, { defaultValue: name })} className='flex-none' variant='pill'>
                {groups.map((key) => (
                  <TabsTrigger key={key} value={key}>
                    {t(name === 'dns' && key === 'rules' ? 'configuration.general.dnsRules' : `configuration.fields.${key}`, { defaultValue: key })}
                    {mark(key)}
                  </TabsTrigger>
                ))}
                {Object.keys(remaining).length > 0
                  ? (
                      <TabsTrigger value='settings'>
                        {t(`configuration.general.${name === 'dns' ? 'dnsSettings' : 'routeSettings'}`)}
                        {mark('settings')}
                      </TabsTrigger>
                    )
                  : null}
              </TabsList>
            </div>
          </ConfigurationSectionBar>
        )}
      >
        {groups.map((key) => <TabsContent className='flex flex-col' key={key} value={key}>{form(properties[key], record[key], `/${name}/${key}`)}</TabsContent>)}
        {Object.keys(remaining).length > 0 ? <TabsContent value='settings'>{form(settingsSchema, record, `/${name}`)}</TabsContent> : null}
      </ConfigurationSectionLayout>
    </Tabs>
  );
}
