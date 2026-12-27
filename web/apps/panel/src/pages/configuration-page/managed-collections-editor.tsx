import type { RJSFSchema } from '@rjsf/utils';

import { useTranslation } from 'react-i18next';
import { isLosslessNumber } from 'lossless-json';
import { useMemo, useRef, useState } from 'react';
import { Badge } from '@shared/components/ui/badge';
import { Input } from '@shared/components/ui/input';
import { Button } from '@shared/components/ui/button';
import { toast } from '@shared/components/ui/toast-manager';
import {
  CircleAlert,
  Trash2,
  Wrench,
} from 'lucide-react';
import { arrayMove, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { Field, FieldError, FieldGroup, FieldLabel } from '@shared/components/ui/field';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@shared/components/ui/dialog';
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from '@shared/components/ui/combobox';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@shared/components/ui/alert-dialog';

import type { JsonObject } from '@/api/api-client';

import { IconAction } from '@/components/icon-action';
import { RegionState } from '@/components/region-state';
import { SortContext, SortOverlay } from '@/components/sortable';

import type { CanonicalDraft } from './use-canonical-configuration';
import type { ConfigurationSchemaResolution } from './use-configuration-schema';

import { SchemaDialogLayout } from './rjsf-shadcn-theme';
import { SchemaSectionForm } from './schema-section-form';
import { encodeCanonicalValue } from './use-canonical-configuration';
import { ConfigurationJsonPreview } from './configuration-json-preview';
import { schemaProblems, summarizeProblems } from './configuration-problems';
import { formReviewFrom, useConfigurationReview, useScopeReveal } from './configuration-review';
import { ConfigurationSectionBar, ConfigurationSectionLayout } from './configuration-section-layout';
import {
  collectionItemSchema,
  panelMetadata,
  schemaDiscriminatorValues,
  schemaProperties,
  uiSchemaFromPanel,
} from './schema-ui';
import { ConfigurationAddAction, ConfigurationList, ConfigurationListActions, ConfigurationListCell, ConfigurationListEmpty, ConfigurationListRow, ConfigurationListTitle } from './configuration-list';

type ManagedCollection = 'endpoints' | 'inbounds' | 'outbounds' | 'services';

interface ManagedCollectionsEditorProps {
  disabled?: boolean;
  linkedTag?: string;
  draft: CanonicalDraft;
  selectedCollection?: ManagedCollection;
  resolution: ConfigurationSchemaResolution;
  onChange: (change: (draft: CanonicalDraft) => CanonicalDraft) => void;
}

interface EntryView {
  id: string;
  tag: string;
  type: string;
  valid: boolean;
  value: JsonObject;
}

function object(value: unknown): JsonObject | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonObject)
    : null;
}

function entries(value: unknown): JsonObject[] {
  return Array.isArray(value) ? value.map((item) => object(item) ?? {}) : [];
}

function entryView(value: JsonObject, index: number): EntryView {
  const identity = [value.tag, value.id, value.name].find(
    (candidate) => typeof candidate === 'string' && candidate !== '',
  );
  const id = typeof identity === 'string' ? identity : `entry-${index + 1}`;
  const type = typeof value.type === 'string' && value.type !== '' ? value.type : 'untyped';
  const tag = typeof value.tag === 'string' && value.tag !== '' ? value.tag : id;
  return {
    id,
    type,
    tag,
    valid: type !== 'untyped',
    value,
  };
}

function nestedString(value: JsonObject, path: string[]): string {
  let current: unknown = value;
  for (const key of path) {
    current = object(current)?.[key];
  }
  return typeof current === 'string' ? current : '';
}

function summaryBadges(value: JsonObject): string[] {
  const host = [value.server, value.listen].find((candidate) => typeof candidate === 'string');
  const port = [value.server_port, value.listen_port].find(
    (candidate) =>
      typeof candidate === 'number' || typeof candidate === 'string' || isLosslessNumber(candidate),
  );
  const result = [
    typeof host === 'string' && host !== ''
      ? `${host}${port === undefined ? '' : `:${String(port)}`}`
      : '',
    nestedString(value, ['tls', 'server_name']),
    nestedString(value, ['transport', 'type']),
    nestedString(value, ['obfs', 'type']),
  ].filter((item) => item !== '');
  return result.slice(0, 3);
}

function schemaLabel(schema: RJSFSchema, language: string, fallback: string): string {
  const value = schema['x-panel'];
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const labels = (value as { label?: Record<string, string> }).label;
    return labels?.[language] ?? labels?.en ?? fallback;
  }
  return fallback;
}

function addressParts(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(addressParts);
  return typeof value === 'string' || typeof value === 'number' || isLosslessNumber(value)
    ? [String(value)].filter(Boolean)
    : [];
}

function entryDetails(value: JsonObject, collection: ManagedCollection): string[] {
  if (collection !== 'inbounds' && collection !== 'outbounds') return summaryBadges(value);
  const host = collection === 'inbounds' ? value.listen : value.server;
  const ports = collection === 'outbounds' ? addressParts(value.server_ports) : [];
  const port = ports.length > 0 ? ports.join(', ') : addressParts(collection === 'inbounds' ? value.listen_port : value.server_port).join(', ');
  const address = typeof host === 'string' ? host : '';
  if (address === '' && port === '') return [];
  const formatted = address.includes(':') && !address.startsWith('[') ? `[${address}]` : address;
  return [`${formatted || '—'}:${port || '—'}`];
}

// Transparent inbounds are reserved by the node. Leave existing entries
// visible for editing or removal without offering them when adding a proxy.
const transparentInbounds = new Set(['tun', 'tproxy', 'redirect']);

function defaultProtocolType(types: string[]): string {
  return types.includes('mixed') ? 'mixed' : (types[0] ?? '');
}

function nextIdentifier(
  items: JsonObject[],
  collection: ManagedCollection,
  unavailableMessage: string,
): string {
  const used = new Set(items.map((item, index) => entryView(item, index).id));
  const prefix = collection === 'services' ? 'service' : collection.slice(0, -1);
  for (let suffix = 1; suffix <= 10_000; suffix += 1) {
    const candidate = `${prefix}-${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
  throw new Error(unavailableMessage);
}

interface EntryRowProps {
  /** The entry's place, which the sort context knows it by. */
  id: string;
  /** The entry's place in the document, where a refused save finds it. */
  pointer: string;
  changed: boolean;
  entry: EntryView;
  invalid: boolean;
  disabled: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onRepair: () => void;
  collection: ManagedCollection;
}

function EntryRow({
  changed,
  disabled,
  entry,
  collection,
  id,
  invalid,
  onDelete,
  onEdit,
  onRepair,
  pointer,
}: EntryRowProps) {
  const { t } = useTranslation();
  const details = entryDetails(entry.value, collection).join(' · ');
  return (
    <ConfigurationListRow
      changed={changed} disabled={disabled} id={id} name={entry.tag} onOpen={onEdit} pointer={pointer}
    >
      <ConfigurationListTitle disabled={disabled} invalid={invalid} onOpen={onEdit}>{entry.tag}</ConfigurationListTitle>
      <ConfigurationListCell>{entry.type === 'untyped' ? t('configuration.managed.untyped') : entry.type}</ConfigurationListCell>
      <ConfigurationListCell optional>
        {entry.valid
          ? details || '—'
          : (
              <span className='flex min-w-0 items-center gap-2'>
                <Badge variant='destructive'>{t('configuration.managed.needsRepair')}</Badge>
                <span className='truncate'>{details}</span>
              </span>
            )}
      </ConfigurationListCell>
      <ConfigurationListActions>
        {!entry.valid && (
          <IconAction disabled={disabled} label={t('configuration.managed.repair')} onClick={onRepair}><Wrench aria-hidden='true' /></IconAction>
        )}
        <IconAction className='text-[var(--color-danger)]' disabled={disabled} label={t('common.delete')} onClick={onDelete}><Trash2 aria-hidden='true' /></IconAction>
      </ConfigurationListActions>
    </ConfigurationListRow>
  );
}

export function ManagedCollectionsEditor({
  disabled = false,
  draft,
  linkedTag,
  onChange,
  resolution,
  selectedCollection,
}: ManagedCollectionsEditorProps) {
  const { i18n, t } = useTranslation();
  const collectionSchemas = Object.entries(schemaProperties(resolution.schema, resolution.schema))
    .filter(
      (entry): entry is [ManagedCollection, RJSFSchema] =>
        panelMetadata(entry[1]).section === 'managed'
        && ['endpoints', 'inbounds', 'outbounds', 'services'].includes(entry[0]),
    )
    .sort(
      ([, left], [, right]) => (panelMetadata(left).order ?? 0) - (panelMetadata(right).order ?? 0),
    );
  const [chosenCollection, setChosenCollection] = useState<ManagedCollection>(
    collectionSchemas[0]?.[0] ?? 'inbounds',
  );
  const collection = selectedCollection ?? chosenCollection;
  const activeSchema
    = collectionSchemas.find(([name]) => name === collection)?.[1] ?? collectionSchemas[0]?.[1];
  const activeCollection
    = activeSchema === undefined
      ? collection
      : (collectionSchemas.find(([, schema]) => schema === activeSchema)?.[0] ?? collection);
  const itemSchema
    = activeSchema === undefined ? null : collectionItemSchema(activeSchema, resolution.schema);
  const items = entries(draft[activeCollection]);
  const views = items.map(entryView);
  const [editing, setEditing] = useState<{ index: number; draft: CanonicalDraft } | null>(() => {
    const index = linkedTag === undefined ? -1 : items.findIndex((item) => item.tag === linkedTag);
    return index < 0 ? null : { index, draft: { [activeCollection]: [items[index]] } };
  });
  const [editOpen, setEditOpen] = useState(editing !== null);
  const [deletingIndex, setDeletingIndex] = useState<number | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [pendingEntry, setPendingEntry] = useState<CanonicalDraft | null>(null);
  const types = itemSchema === null
    ? []
    : schemaDiscriminatorValues(itemSchema, resolution.schema, 'type')
        .filter(type => activeCollection !== 'inbounds' || !transparentInbounds.has(type));
  const [newID, setNewID] = useState('');
  const [newType, setNewType] = useState(() => defaultProtocolType(types));
  const protocolAnchorRef = useRef<HTMLDivElement>(null);
  const newTypeValid = types.includes(newType);
  const usedIDs = useMemo(() => new Set(views.map((entry) => entry.id)), [views]);
  const newIDValid = newID !== '' && newID.trim() === newID && !usedIDs.has(newID);
  const page = useConfigurationReview();
  const pageReview = page === null ? null : formReviewFrom(page, '');
  // A problem the editor shows brings its entry's row into view.
  useScopeReveal(`/${activeCollection}`);
  // Refused applies of the open dialog; each opening starts with none.
  const [refusals, setRefusals] = useState(0);
  const dialogPointer = `/${activeCollection}/0`;
  const editedEntry = editing === null ? undefined : entries(editing.draft[activeCollection])[0];
  const pendingValue = pendingEntry === null ? undefined : entries(pendingEntry[activeCollection])[0];
  const dialogProblems = useMemo(() => {
    const value = editOpen ? editedEntry : createOpen ? pendingValue : undefined;
    if (itemSchema === null || value === undefined) return [];
    return schemaProblems(itemSchema, resolution.schema, value, dialogPointer);
  }, [createOpen, dialogPointer, editOpen, editedEntry, itemSchema, pendingValue, resolution.schema]);

  /** Whether the open dialog may apply its entry; one that breaks its schema's limits stays on its first problem. */
  function applicable(): boolean {
    if (dialogProblems.length === 0) return true;
    setRefusals((current) => current + 1);
    toast.add({ title: t('configuration.problem.notApplied'), description: summarizeProblems(dialogProblems, t, i18n.language), type: 'error' });
    return false;
  }

  function replace(next: JsonObject[]) {
    if (disabled) return;
    onChange((current) => ({
      ...current,
      [activeCollection]: next,
    }));
  }

  /** Moves an entry to another's place, as a drag drops it. */
  function move(from: number, to: number) {
    if (disabled || from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return;
    replace(arrayMove(items, from, to));
  }

  function repair(index: number) {
    const next = [...items];
    const fallbackID = nextIdentifier(
      items.filter((_, itemIndex) => itemIndex !== index),
      activeCollection,
      t('configuration.managed.noAvailableIdentifier'),
    );
    const current = next[index];
    if ((typeof current.type !== 'string' || current.type === '') && types.length === 0) return;
    const currentID
      = typeof current.tag === 'string'
        && current.tag !== ''
        && !views.some((entry, itemIndex) => itemIndex !== index && entry.id === current.tag)
        ? current.tag
        : fallbackID;
    next[index] = {
      ...current,
      type:
        typeof current.type === 'string' && current.type !== ''
          ? current.type
          : defaultProtocolType(types),
      tag: typeof current.tag === 'string' && current.tag !== '' ? current.tag : currentID,
    };
    replace(next);
  }

  function openCreate() {
    setNewID(
      nextIdentifier(items, activeCollection, t('configuration.managed.noAvailableIdentifier')),
    );
    setNewType(defaultProtocolType(types));
    setPendingEntry(null);
    setRefusals(0);
    setCreateOpen(true);
  }

  function create() {
    if (!newIDValid || !newTypeValid || disabled) return;
    setPendingEntry({ [activeCollection]: [{ type: newType, tag: newID }] });
  }

  const identityField = (
    <Field className={pendingEntry === null ? undefined : 'schema-form__field'} data-invalid={createOpen && !newIDValid ? true : undefined}>
      <FieldLabel htmlFor='managed-new-id'>{t('configuration.managed.panelID')}</FieldLabel>
      <div className='schema-form__control'>
        <Input
          aria-invalid={createOpen && !newIDValid ? true : undefined}
          aria-describedby={createOpen && !newIDValid ? 'managed-new-id-error' : undefined}
          disabled={disabled}
          id='managed-new-id'
          onChange={(event) => setNewID(event.currentTarget.value)}
          value={newID}
        />
      </div>
      {createOpen && !newIDValid ? <FieldError id='managed-new-id-error'>{t('configuration.managed.panelIDHelp')}</FieldError> : null}
    </Field>
  );

  const listed = activeSchema !== undefined && itemSchema !== null;
  // The same words name the header's action and the dialog it opens.
  const addLabel = t(`configuration.managed.add.${activeCollection}`);
  const add = (
    <ConfigurationAddAction disabled={disabled || types.length === 0} label={addLabel} onClick={openCreate} />
  );
  return (
    <>
      <ConfigurationSectionLayout
        bar={selectedCollection === undefined && (
          <ConfigurationSectionBar>
            <div className='mr-auto flex min-w-0 items-center gap-2 overflow-x-auto [scrollbar-width:none] *:whitespace-nowrap' role='tablist' aria-label={t('configuration.managed.collections')}>
              {collectionSchemas.map(([name, schema]) => (
                <Button
                  aria-selected={name === activeCollection} key={name}
                  onClick={() => setChosenCollection(name)} role='tab' size='sm' type='button'
                  variant={name === activeCollection ? 'secondary' : 'ghost'}
                >
                  {schemaLabel(schema, i18n.language, t(`configuration.managed.collection.${name}`))}
                </Button>
              ))}
            </div>
          </ConfigurationSectionBar>
        )}
      >
        {!listed
          ? (
              <RegionState icon={CircleAlert} title={t('configuration.schema.noManagedFields')} />
            )
          : (
              <>
                <ConfigurationList
                  add={add}
                  label={t(`configuration.managed.collection.${activeCollection}`)}
                  sortable
                  columns={[
                    { label: t('configuration.fields.tag') },
                    { label: t('configuration.fields.type'), className: 'w-40 max-sm:w-auto' },
                    { label: t(activeCollection === 'inbounds' ? 'configuration.managed.listenAddress' : activeCollection === 'outbounds' ? 'configuration.managed.serverAddress' : 'configuration.general.summary'), optional: true },
                  ]}
                >
                  <SortContext
                    ended={t('common.orderUpdated')}
                    instructions={t('common.reorderInstructions')}
                    items={views.map((entry, index) => ({ id: String(index), label: entry.tag }))}
                    onMove={(active, over) => move(Number(active), Number(over))}
                    renderOverlay={(id) => {
                      const entry = views[Number(id)];
                      return entry ? <SortOverlay detail={entry.type === 'untyped' ? undefined : entry.type} name={entry.tag} /> : null;
                    }}
                    strategy={verticalListSortingStrategy}
                  >
                    {views.map((entry, index) => (
                      <EntryRow
                        disabled={disabled} entry={entry} collection={activeCollection}
                        id={String(index)}
                        pointer={`/${activeCollection}/${index}`}
                        changed={pageReview?.entryChanged(`/${activeCollection}`, index, items[index]) ?? false}
                        invalid={pageReview?.problemWithin(`/${activeCollection}/${index}`) ?? false}
                        key={`${entry.id}:${encodeCanonicalValue(entry.value)}`}
                        onDelete={() => setDeletingIndex(index)}
                        onEdit={() => {
                          setEditing({ index, draft: { [activeCollection]: [items[index]] } });
                          setRefusals(0);
                          setEditOpen(true);
                        }}
                        onRepair={() => repair(index)}
                      />
                    ))}
                  </SortContext>
                </ConfigurationList>
                {views.length === 0 ? <ConfigurationListEmpty className='flex-1' /> : null}
              </>
            )}
      </ConfigurationSectionLayout>

      <Dialog open={editOpen} onOpenChange={setEditOpen} onOpenChangeComplete={(open) => {
        if (!open) setEditing(null);
      }}>
        <DialogContent className='configuration-entry-dialog'>
          <DialogHeader>
            <DialogTitle>{t('configuration.general.editEntry')}</DialogTitle>
            <DialogDescription className='sr-only'>{t('configuration.general.editDescription')}</DialogDescription>
          </DialogHeader>
          {editing !== null && itemSchema !== null && views[editing.index] !== undefined
            ? (
                <div className='configuration-entry-dialog__body'>
                  <SchemaSectionForm
                    dialogLayout
                    dialogJsonPreview={(
                      <ConfigurationJsonPreview
                        value={encodeCanonicalValue(entries(editing.draft[activeCollection])[0], 2)}
                      />
                    )}
                    basePointer={dialogPointer}
                    data={entries(editing.draft[activeCollection])[0]}
                    disabled={disabled || !views[editing.index].valid}
                    revealNonce={refusals}
                    showProblems={refusals > 0}
                    onChange={(change) => setEditing((current) => current === null
                      ? null
                      : { ...current, draft: change(current.draft) })}
                    protectedPaths={[`/${activeCollection}/0/type`]}
                    resolution={resolution}
                    schema={itemSchema}
                    uiSchema={{
                      ...uiSchemaFromPanel(itemSchema, ['type'], resolution.schema, entries(editing.draft[activeCollection])[0]),
                      type: { 'ui:readonly': true },
                    }}
                  />

                </div>
              )
            : null}
          <DialogFooter>
            <DialogClose render={<Button type='button' variant='outline' />}>{t('common.cancel')}</DialogClose>
            <Button disabled={disabled || editing === null || !views[editing.index]?.valid} type='button' onClick={() => {
              if (editing === null || !applicable()) return;
              const updated = entries(editing.draft[activeCollection])[0];
              replace(items.map((item, index) => index === editing.index ? updated : item));
              setEditOpen(false);
            }}>
              {t('configuration.general.saveChanges')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        onOpenChange={setCreateOpen}
        onOpenChangeComplete={(open) => {
          if (!open) {
            setPendingEntry(null);
          }
        }}
        open={createOpen}
      >
        <DialogContent className='configuration-entry-dialog'>
          <DialogHeader>
            <DialogTitle>{addLabel}</DialogTitle>
            <DialogDescription className='sr-only'>{t('configuration.managed.createDescription')}</DialogDescription>
          </DialogHeader>
          <div className='configuration-entry-dialog__body'>
            {pendingEntry === null
              ? (
                  <SchemaDialogLayout schema={{ type: 'object' }} data={{}}>
                    <FieldGroup className='configuration-entry-dialog__identity'>
                      {identityField}
                      <Field>
                        <FieldLabel htmlFor='managed-new-type'>
                          {t('configuration.managed.protocol')}
                        </FieldLabel>
                        <Combobox
                          items={types}
                          autoHighlight
                          openOnInputClick={false}
                          disabled={disabled}
                          onValueChange={(value) => setNewType(value ?? '')}
                          onInputValueChange={setNewType}
                          inputValue={newType}
                          value={newTypeValid ? newType : null}
                        >
                          <div className='flex min-w-0 items-center gap-2' ref={protocolAnchorRef}>
                            <ComboboxInput className='min-w-0 flex-1' id='managed-new-type'
                              disabled={disabled} showTrigger={false} />
                            <Button aria-label={t('configuration.managed.chooseProtocol')}
                              disabled={disabled} size='icon' type='button'
                              variant='secondary' render={<ComboboxTrigger />} />
                          </div>
                          <ComboboxContent anchor={protocolAnchorRef} side='bottom' collisionPadding={12}
                            collisionAvoidance={{ side: 'none', align: 'shift', fallbackAxisSide: 'none' }}>
                            <ComboboxEmpty>{t('configuration.managed.noMatchingProtocol')}</ComboboxEmpty>
                            <ComboboxList>
                              {(type: string) => (
                                <ComboboxGroup key={type}>
                                  <ComboboxItem value={type}>{type}</ComboboxItem>
                                </ComboboxGroup>
                              )}
                            </ComboboxList>
                          </ComboboxContent>
                        </Combobox>
                      </Field>
                    </FieldGroup>
                  </SchemaDialogLayout>
                )
              : itemSchema !== null
                ? (
                    <SchemaSectionForm
                      dialogLayout
                      dialogSectionContent={{ basic: (
                        <FieldGroup className='schema-form configuration-entry-dialog__identity'>
                          {identityField}
                        </FieldGroup>
                      ) }}
                      basePointer={dialogPointer}
                      data={entries(pendingEntry[activeCollection])[0]}
                      disabled={disabled}
                      revealNonce={refusals}
                      showProblems={refusals > 0}
                      onChange={(change) => setPendingEntry((current) => current === null ? null : change(current))}
                      protectedPaths={[`/${activeCollection}/0/type`, `/${activeCollection}/0/tag`]}
                      resolution={resolution}
                      schema={itemSchema}
                      uiSchema={{
                        ...uiSchemaFromPanel(
                          itemSchema, [], resolution.schema, entries(pendingEntry[activeCollection])[0],
                        ),
                        tag: { 'ui:widget': 'hidden' },
                        type: { 'ui:readonly': true },
                      }}
                    />
                  )
                : null}
          </div>
          <DialogFooter>
            <DialogClose render={<Button type='button' variant='outline' />}>{t('common.cancel')}</DialogClose>
            <Button
              disabled={disabled || (createOpen && !newIDValid) || !newTypeValid}
              onClick={() => {
                if (pendingEntry === null) {
                  create();
                  return;
                }
                if (!applicable()) return;
                replace([...items, { ...entries(pendingEntry[activeCollection])[0], tag: newID }]);
                setCreateOpen(false);
              }}
              type='button'
            >
              {t(pendingEntry === null ? 'configuration.general.continue' : 'common.create')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        onOpenChange={(open) => !open && setDeletingIndex(null)}
        open={deletingIndex !== null}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('configuration.managed.deleteTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('configuration.managed.deleteDescription', {
                name: deletingIndex === null ? '' : views[deletingIndex]?.tag,
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              disabled={disabled}
              onClick={() => {
                if (deletingIndex !== null) replace(items.filter((_, index) => index !== deletingIndex));
                setDeletingIndex(null);
              }}
              variant='destructive'
            >
              {t('common.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
