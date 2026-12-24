import type { StateEffect } from '@codemirror/state';

import { EditorView } from '@codemirror/view';
import { closeSearchPanel } from '@codemirror/search';
import { foldedRanges, foldService, StreamLanguage, unfoldEffect } from '@codemirror/language';

import type { SubscriptionClient } from '@/api/api-client';

/** Loon uses named sections, key/value pairs and comma-separated rules. */
export const loon = [
  StreamLanguage.define({
    name: 'loon',
    token(stream) {
      if (stream.eatSpace()) return null;
      if (stream.sol()) {
        if (stream.match(/^(?:#|;|\/\/).*/, true)) return 'comment';
        if (stream.match(/^\[.+\]$/, true)) return 'keyword';
        if (stream.match(/^[A-Z-]+(?=,)/, true)) return 'keyword';
      }
      if (stream.match(/^[^,=]+(?==)/, true)) return 'propertyName';
      if (stream.eat(/[,=]/)) return 'punctuation';
      if (stream.match(/^(?:true|false|DIRECT|REJECT)(?=,|$)/, true)) return 'keyword';
      if (stream.match(/^\d+(?=,|$)/, true)) return 'number';
      stream.match(/^[^,=]+/);
      return 'string';
    },
  }),
  foldService.of(({ doc }, start, end) => {
    if (doc.sliceString(start, start + 1) !== '[') return null;
    let last = end;
    for (let n = doc.lineAt(start).number + 1; n <= doc.lines; n++) {
      const line = doc.line(n);
      if (line.text.startsWith('[')) break;
      if (line.length) last = line.to;
    }
    return last > end ? { from: end, to: last } : null;
  }),
];

export interface DocumentSection {
  line: number;
  name: string;
  parent?: string;
}

/** Use the headings in the rendered file, including optional and empty sections. */
export function documentSections(client: SubscriptionClient, content: string) {
  const sections: DocumentSection[] = [];
  let parent = '';
  content.split('\n').forEach((text, index) => {
    const line = index + 1;
    switch (client) {
      case 'sing-box': {
        // The JSON renderer indents by two spaces. Keep just the routing and DNS subheadings.
        const root = /^ {2}"([\w-]+)":/.exec(text);
        if (root) {
          parent = root[1];
          sections.push({ line, name: parent });
        } else if (parent === 'dns' || parent === 'route') {
          const child = /^ {4}"(rules|servers|rule_set|final)":/.exec(text);
          if (child) sections.push({ line, name: child[1], parent });
        }
        break;
      }
      case 'mihomo': {
        const block = /^([\w-]+):(?: \[\]| \{\})?$/.exec(text);
        if (block) sections.push({ line, name: block[1] });
        // The initial scalars share a single entry.
        else if (line === 1) sections.push({ line, name: '' });
        break;
      }
      case 'loon': {
        const heading = /^\[([^\]]+)\]$/.exec(text);
        if (heading) sections.push({ line, name: heading[1] });
        break;
      }
    }
  });
  return sections;
}

export function routingSection(client: SubscriptionClient, sections: DocumentSection[]) {
  switch (client) {
    case 'sing-box': return sections.find(item => item.parent === 'route' && item.name === 'rules');
    case 'mihomo': return sections.find(item => item.name === 'rules');
    case 'loon': return sections.find(item => item.name === 'Rule');
  }
}

export function trackSection(sections: DocumentSection[], onChange: (section: DocumentSection) => void) {
  function follow(line: number) {
    const current = sections.findLast(item => item.line <= line) ?? sections[0];
    if (current) onChange(current);
  }

  return [
    EditorView.updateListener.of(({ selectionSet, docChanged, state }) => {
      if (selectionSet || docChanged) follow(state.doc.lineAt(state.selection.main.head).number);
    }),
    EditorView.domEventObservers({
      scroll(_, view) {
        const { scrollTop, clientHeight, scrollHeight } = view.scrollDOM;
        const top = view.lineBlockAtHeight(scrollTop + 1).from;
        // Near the end a jump cannot bring its heading to the top.
        const selected = view.state.selection.main.head;
        const atEnd = scrollTop + clientHeight >= scrollHeight - 1;
        const pos = atEnd ? (selected >= top ? selected : view.state.doc.length) : top;
        follow(view.state.doc.lineAt(pos).number);
      },
    }),
  ];
}

export function revealSection(view: EditorView, section: DocumentSection) {
  closeSearchPanel(view);
  const line = view.state.doc.line(section.line);
  const offset = line.from + line.text.search(/\S/);
  const effects: StateEffect<unknown>[] = [EditorView.scrollIntoView(line.from, { x: 'start', xMargin: 12, y: 'start', yMargin: 5 })];
  foldedRanges(view.state).between(line.from, line.to, (from, to) => {
    effects.push(unfoldEffect.of({ from, to }));
  });
  view.dispatch({ selection: { anchor: offset }, effects });
  view.focus();
}
