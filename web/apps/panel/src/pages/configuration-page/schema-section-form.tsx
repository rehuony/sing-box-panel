import type { ReactNode } from 'react';
import type { IChangeEvent } from '@rjsf/core';
import type { RJSFSchema, UiSchema, ValidatorType } from '@rjsf/utils';

import { useId, useMemo } from 'react';
import { getSchemaType } from '@rjsf/utils';
// @rjsf/core's entry also loads its test registry, which imports the Ajv validator.
import Form from '@rjsf/core/lib/components/Form.js';

import type { CanonicalDraft } from './use-canonical-configuration';
import type { ConfigurationSchemaResolution } from './use-configuration-schema';
import type { SchemaDialogGroup } from './rjsf-shadcn-theme/schema-dialog-groups';

import { schemaProblems } from './configuration-problems';
import { encodeCanonicalValue } from './use-canonical-configuration';
import { documentWithoutValue, documentWithValue, valueAtPointer } from './canonical-document';
import { panelRJSFFields, panelRJSFTemplates, panelRJSFWidgets, SchemaDialogLayout } from './rjsf-shadcn-theme';
import { changedPointers, formReviewFrom, topKey, useConfigurationReview, useLocalReview } from './configuration-review';
import {
  isByteArraySchema,
  mergeSchemaKnownData,
  projectSchemaKnownData,
  resolvedSchema,
  selfContainedSchema,
  uiSchemaFromPanel,
} from './schema-ui';

interface SchemaSectionFormProps {
  data: unknown;
  disabled?: boolean;
  schema: RJSFSchema;
  basePointer: string;
  uiSchema?: UiSchema;
  /** In a dialog, a count of refused applies; each new one opens the first problem. */
  revealNonce?: number;
  dialogLayout?: boolean;
  /** In a dialog, whether every problem shows, as after a refused apply. */
  showProblems?: boolean;
  protectedPaths?: string[];
  dialogJsonPreview?: ReactNode;
  onTouched?: (paths: string[]) => void;
  resolution: ConfigurationSchemaResolution;
  dialogSectionContent?: Partial<Record<SchemaDialogGroup, ReactNode>>;
  onChange: (change: (draft: CanonicalDraft) => CanonicalDraft) => void;
}

function displayCopy(value: unknown): unknown {
  return value === undefined ? {} : JSON.parse(encodeCanonicalValue(value));
}

function joinPointer(base: string, relative: string): string {
  if (relative === '') return base;
  return `${base}${relative}`;
}

function isProtected(pointer: string, protectedPaths: string[]): boolean {
  return protectedPaths.some((protectedPath) =>
    pointer === protectedPath || pointer.startsWith(`${protectedPath}/`),
  );
}

function valueMatchesSchema(schema: RJSFSchema, root: RJSFSchema, value: unknown): boolean {
  const resolved = resolvedSchema(schema, root, value);
  if (resolved.const !== undefined && !Object.is(resolved.const, value)) return false;
  if (Array.isArray(resolved.enum) && !resolved.enum.some((candidate) => Object.is(candidate, value))) return false;
  const types = Array.isArray(resolved.type) ? resolved.type : resolved.type === undefined ? [] : [resolved.type];
  if (types.length > 0) {
    const matchesType = types.some((type) => {
      switch (type) {
        case 'null': return value === null;
        case 'array': return Array.isArray(value);
        case 'object': return value !== null && typeof value === 'object' && !Array.isArray(value);
        case 'integer': return typeof value === 'number' && Number.isInteger(value);
        case 'number': return typeof value === 'number';
        case 'string': return typeof value === 'string';
        case 'boolean': return typeof value === 'boolean';
        default: return true;
      }
    });
    if (!matchesType) return false;
  }
  // Representation matching must inspect array members as well as the outer type:
  // a byte sequence and a list of strings/byte sequences are both JSON arrays.
  for (const keyword of ['anyOf', 'oneOf'] as const) {
    if (resolved[keyword] && !resolved[keyword].some((branch) => typeof branch === 'boolean'
      ? branch
      : valueMatchesSchema(branch, root, value))) {
      return false;
    }
  }
  if (Array.isArray(value) && resolved.items && typeof resolved.items === 'object' && !Array.isArray(resolved.items)) {
    // Prefer the ordinary list editor for an ambiguous empty array. RJSF otherwise
    // falls back to the first option (even if that is a string) when array scores tie.
    // This is only UI matching; the core still accepts empty bytes.
    if (value.length === 0 && isByteArraySchema(resolved, root)) return false;
    const itemSchema = resolved.items;
    if (!value.every((item) => valueMatchesSchema(itemSchema, root, item))) return false;
  }
  return true;
}

// The panel's schema check and the node's sing-box check gate a
// configuration; the form only matches values to schema branches.
const structuralValidator: ValidatorType<unknown> = {
  isValid(schema, formData, rootSchema) {
    return valueMatchesSchema(schema, rootSchema, formData);
  },
  rawValidation() {
    return { errors: [] };
  },
  validateFormData() {
    return { errors: [], errorSchema: {} };
  },
};

export function SchemaSectionForm({
  basePointer,
  data,
  disabled = false,
  dialogLayout = false,
  dialogSectionContent,
  dialogJsonPreview,
  onChange,
  onTouched,
  protectedPaths = [],
  resolution,
  schema,
  showProblems = false,
  revealNonce = 0,
  uiSchema,
}: SchemaSectionFormProps) {
  const formId = useId();
  // The editor's own sections share the page's review; a dialog reviews the value it edits.
  const page = useConfigurationReview();
  const pageReview = page !== null && !dialogLayout;
  const localProblems = useMemo(
    () => pageReview ? [] : schemaProblems(schema, resolution.schema, data, basePointer),
    [basePointer, data, pageReview, resolution.schema, schema],
  );
  const localReview = useLocalReview(localProblems, showProblems, basePointer);
  const review = pageReview ? formReviewFrom(page, basePointer) : localReview;
  const formSchema = useMemo(
    () => selfContainedSchema(schema, resolution.schema, data, basePointer.split('/').filter(Boolean)),
    [basePointer, data, resolution.schema, schema],
  );
  const external = useMemo(
    () => displayCopy(projectSchemaKnownData(schema, resolution.schema, data)
      ?? (getSchemaType(resolvedSchema(schema, resolution.schema)) === 'array' ? [] : {})),
    [data, resolution.schema, schema],
  );
  function handleChange(event: IChangeEvent) {
    const next = event.formData;
    const losslessNext = mergeSchemaKnownData(
      schema,
      resolution.schema,
      data,
      external,
      next,
    );
    const changed = changedPointers(external, next)
      .map((pointer) => joinPointer(basePointer, pointer))
      .filter((pointer) => !isProtected(pointer, protectedPaths));
    if (changed.length === 0) return;
    onTouched?.(changed);
    onChange((draft) => {
      let updated = draft;
      for (const pointer of changed) {
        const relative = pointer.slice(basePointer.length);
        const value = relative === ''
          ? losslessNext
          : valueAtDisplayPointer(losslessNext, relative);
        // Materialize optional object parents only for an actual edit, never on render.
        if (value !== undefined) {
          const segments = pointer.split('/');
          for (let end = 2; end < segments.length; end += 1) {
            const parent = segments.slice(0, end).join('/');
            if (valueAtPointer(updated, parent) == null) {
              updated = documentWithValue(updated, parent, {}) as CanonicalDraft;
            }
          }
        }
        updated = value === undefined
          ? documentWithoutValue(updated, pointer) as CanonicalDraft
          : documentWithValue(updated, pointer, value) as CanonicalDraft;
      }
      return updated;
    });
  }

  const form = (
    <Form
      className='schema-form'
      disabled={disabled}
      experimental_defaultFormStateBehavior={{ emptyObjectFields: 'populateRequiredDefaults' }}
      fields={panelRJSFFields}
      formContext={{ review }}
      formData={external}
      idPrefix={`schema-${formId}`}
      noHtml5Validate
      onChange={handleChange}
      schema={formSchema}
      showErrorList={false}
      templates={panelRJSFTemplates}
      uiSchema={{
        ...uiSchemaFromPanel(schema, [], resolution.schema, data),
        ...uiSchema,
        'ui:submitButtonOptions': { norender: true },
      }}
      validator={structuralValidator}
      widgets={panelRJSFWidgets}
    />
  );
  const first = review.shown[0];
  const reveal = revealNonce > 0 && first
    ? { key: topKey(first.pointer, basePointer), pointer: first.pointer, nonce: revealNonce }
    : undefined;
  return dialogLayout
    ? (
        <SchemaDialogLayout schema={schema} root={resolution.schema} data={external}
          problemKeys={review.shown.map((problem) => topKey(problem.pointer, basePointer))}
          reveal={reveal}
          sectionContent={dialogSectionContent} jsonPreview={dialogJsonPreview}>
          {form}
        </SchemaDialogLayout>
      )
    : form;
}

function valueAtDisplayPointer(value: unknown, pointer: string): unknown {
  if (pointer === '') return value;
  let current = value;
  for (const encodedToken of pointer.slice(1).split('/')) {
    const token = encodedToken.replaceAll('~1', '/').replaceAll('~0', '~');
    if (Array.isArray(current)) {
      current = current[Number(token)];
    } else if (current !== null && typeof current === 'object') {
      current = (current as Record<string, unknown>)[token];
    } else {
      return undefined;
    }
  }
  return current;
}
