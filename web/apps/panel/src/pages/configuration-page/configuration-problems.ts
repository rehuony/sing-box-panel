import type { TFunction } from 'i18next';
import type { RJSFSchema } from '@rjsf/utils';

import { isLosslessNumber } from 'lossless-json';

import { resolvedSchema } from './schema-ui';
import { configurationFieldHelp } from './configuration-field-help';

export type ConfigurationProblemKind = 'duration' | 'enum' | 'maximum' | 'minimum' | 'pattern' | 'range' | 'required';

/** A value that breaks a limit its schema states, at a JSON pointer of the checked document. */
export interface ConfigurationProblem {
  pointer: string;
  maximum?: number;
  minimum?: number;
  kind: ConfigurationProblemKind;
}

function objectSchema(value: unknown): RJSFSchema | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RJSFSchema : undefined;
}

function numeric(value: unknown): number | undefined {
  if (typeof value === 'number') return value;
  return isLosslessNumber(value) ? Number(value.value) : undefined;
}

function typeMatches(schema: RJSFSchema, value: unknown): boolean {
  const types = Array.isArray(schema.type) ? schema.type : schema.type === undefined ? [] : [schema.type];
  if (types.length === 0) return true;
  return types.some((type) => {
    switch (type) {
      case 'null': return value === null;
      case 'array': return Array.isArray(value);
      case 'object': return objectSchema(value) !== undefined && !isLosslessNumber(value);
      case 'integer': return Number.isInteger(numeric(value));
      case 'number': return numeric(value) !== undefined;
      case 'string': return typeof value === 'string';
      case 'boolean': return typeof value === 'boolean';
      default: return true;
    }
  });
}

function sameValue(left: unknown, right: unknown): boolean {
  const number = numeric(right);
  if (typeof left === 'number' && number !== undefined) return left === number;
  return JSON.stringify(left) === JSON.stringify(right);
}

function escapeToken(token: string): string {
  return token.replaceAll('~', '~0').replaceAll('/', '~1');
}

function childSchema(schema: RJSFSchema, key: string): RJSFSchema | undefined {
  const named = objectSchema(schema.properties?.[key]);
  if (named) return named;
  for (const [pattern, value] of Object.entries(schema.patternProperties ?? {})) {
    try {
      if (new RegExp(pattern, 'u').test(key)) return objectSchema(value);
    } catch {
      // A pattern this engine cannot read states no limit the form can check.
    }
  }
  return objectSchema(schema.additionalProperties);
}

/** Problems of the schema itself, ignoring any union it offers. */
function ownProblems(schema: RJSFSchema, root: RJSFSchema, value: unknown, pointer: string): ConfigurationProblem[] {
  const problems: ConfigurationProblem[] = [];
  const number = numeric(value);
  if (number !== undefined) {
    const minimum = typeof schema.exclusiveMinimum === 'number' ? schema.exclusiveMinimum : schema.minimum;
    const maximum = typeof schema.exclusiveMaximum === 'number' ? schema.exclusiveMaximum : schema.maximum;
    const below = minimum !== undefined && (typeof schema.exclusiveMinimum === 'number' ? number <= minimum : number < minimum);
    const above = maximum !== undefined && (typeof schema.exclusiveMaximum === 'number' ? number >= maximum : number > maximum);
    if ((below || above) && minimum !== undefined && maximum !== undefined) problems.push({ pointer, kind: 'range', minimum, maximum });
    else if (below) problems.push({ pointer, kind: 'minimum', minimum });
    else if (above) problems.push({ pointer, kind: 'maximum', maximum });
  }
  if (typeof value === 'string' && typeof schema.pattern === 'string') {
    try {
      if (!new RegExp(schema.pattern, 'u').test(value)) {
        // The schema's only patterns are sing-box durations; name them so.
        problems.push({ pointer, kind: /\(ns\|us\|/.test(schema.pattern) ? 'duration' : 'pattern' });
      }
    } catch {
      // As above, an unreadable pattern is no checkable limit.
    }
  }
  const allowed = schema.const !== undefined ? [schema.const] : Array.isArray(schema.enum) ? schema.enum : undefined;
  if (allowed !== undefined && !allowed.some((candidate) => sameValue(candidate, value))) problems.push({ pointer, kind: 'enum' });
  const record = objectSchema(value);
  if (record !== undefined && !isLosslessNumber(value)) {
    for (const key of Array.isArray(schema.required) ? schema.required : []) {
      if (!Object.hasOwn(record, key)) problems.push({ pointer: `${pointer}/${escapeToken(key)}`, kind: 'required' });
    }
    for (const [key, item] of Object.entries(record)) {
      problems.push(...schemaProblems(childSchema(schema, key), root, item, `${pointer}/${escapeToken(key)}`));
    }
  }
  if (Array.isArray(value)) {
    const items = objectSchema(schema.items);
    if (items) value.forEach((item, index) => problems.push(...schemaProblems(items, root, item, `${pointer}/${index}`)));
  }
  return problems;
}

/**
 * The limits a schema states that a value breaks: ranges, patterns such as
 * durations, allowed values and required properties. A union takes the branch
 * of the value's type that the value fits best; a value no branch's type
 * accepts is left to the core's check, as is anything the schema does not say.
 */
export function schemaProblems(
  schema: RJSFSchema | undefined,
  root: RJSFSchema,
  value: unknown,
  pointer = '',
): ConfigurationProblem[] {
  if (schema === undefined || value === undefined) return [];
  const resolved = resolvedSchema(schema, root, value);
  const union = resolved.oneOf ?? resolved.anyOf;
  if (!Array.isArray(union) || union.length === 0) return ownProblems(resolved, root, value, pointer);
  const { anyOf: _anyOf, oneOf: _oneOf, ...base } = resolved;
  const branches = union.map(objectSchema).filter((branch): branch is RJSFSchema =>
    branch !== undefined && typeMatches(resolvedSchema(branch, root, value), value));
  let best: ConfigurationProblem[] | undefined;
  for (const branch of branches) {
    const found = schemaProblems(branch, root, value, pointer);
    if (best === undefined || found.length < best.length) best = found;
    if (found.length === 0) break;
  }
  return [...ownProblems(base, root, value, pointer), ...(best ?? [])];
}

/** The problem in the interface's language, led by the field's own label. */
export function describeProblem(problem: ConfigurationProblem, t: TFunction, language: string): string {
  const tokens = problem.pointer.split('/').slice(1).map((token) => token.replaceAll('~1', '/').replaceAll('~0', '~'));
  const key = [...tokens].reverse().find((token) => !/^\d+$/.test(token)) ?? '';
  const label = (language.startsWith('zh') ? configurationFieldHelp(key, tokens)?.[0] : undefined)
    ?? t(`configuration.fields.${key}`, { defaultValue: key });
  return t(`configuration.problem.${problem.kind}`, { field: label, minimum: problem.minimum, maximum: problem.maximum });
}

/** A refusal's account: the one problem, or how many with the first. */
export function summarizeProblems(problems: readonly ConfigurationProblem[], t: TFunction, language: string): string {
  const first = problems[0] === undefined ? '' : describeProblem(problems[0], t, language);
  return problems.length > 1 ? t('configuration.problem.more', { count: problems.length, first }) : first;
}
