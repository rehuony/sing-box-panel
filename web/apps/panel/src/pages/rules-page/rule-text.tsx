import type { Ref } from 'react';
import type { EditorView } from '@codemirror/view';

import { CodeEditor } from '@/components/code-editor';

import { ruleText } from './rule-text-language';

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
