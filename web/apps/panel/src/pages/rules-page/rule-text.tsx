import type { Ref } from 'react';
import type { EditorView } from '@codemirror/view';
import type { StringStream } from '@codemirror/language';

import { StreamLanguage } from '@codemirror/language';

import { CodeEditor } from '@/components/code-editor';

import { readLine } from './rule-lines';

/** Where the tokenizer is on a line: before the type, after it, at the value, or past it. */
interface LineState {
  /** The value's colour, from the line's type. */
  value: string;
  step: 'start' | 'comma' | 'value' | 'rest';
}

/** The token a value takes: a list as a property, an address as a number, a domain as a string. */
function valueToken(type: string): string {
  if (type === 'RULE-SET' || type === 'GEOSITE' || type === 'GEOIP') return 'propertyName';
  return type.startsWith('IP') ? 'number' : 'string';
}

/**
 * Rule text as the rule set reads it: the type of a classic rule, its comma
 * and its value, a list, an address or a domain on a line of its own, and
 * comments; a line it cannot read is marked whole.
 */
const ruleText = StreamLanguage.define<LineState>({
  name: 'rules',
  startState: () => ({ step: 'start', value: 'string' }),
  token(stream: StringStream, state: LineState) {
    if (stream.sol()) {
      state.step = 'start';
      const line = stream.string;
      const read = readLine(line);
      if (read === 'blank') {
        stream.skipToEnd();
        return line.trim() ? 'comment' : null;
      }
      if (read === null) {
        stream.skipToEnd();
        return 'invalid';
      }
      const classic = /^\s*([A-Z0-9-]+)\s*,/i.exec(line);
      if (!classic) {
        stream.skipToEnd();
        return read.kind === 'list' ? 'propertyName' : read.kind === 'ip_cidr' ? 'number' : 'string';
      }
      state.value = valueToken(classic[1]!.toUpperCase());
    }
    if (stream.eatSpace()) return null;
    switch (state.step) {
      case 'start':
        stream.match(/^[A-Z0-9-]+/i);
        state.step = 'comma';
        return 'keyword';
      case 'comma':
        stream.next();
        state.step = 'value';
        return 'punctuation';
      case 'value':
        stream.match(/^[^,\s]+/);
        state.step = 'rest';
        return state.value;
      default:
        stream.skipToEnd();
        return 'comment';
    }
  },
});

/** A set as rule text, one rule a line, with line numbers and the rules' colours. */
export function RuleText({ label, onChange, ref, value }: {
  value: string;
  label: string;
  ref: Ref<EditorView | null>;
  onChange: (value: string) => void;
}) {
  return (
    <div className='min-h-0 flex-1 border-t'>
      <CodeEditor extensions={ruleText} label={label} language='plain' onChange={onChange} ref={ref} value={value} />
    </div>
  );
}
