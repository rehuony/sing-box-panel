import type { StateEffect } from '@codemirror/state';

import { Decoration, EditorView, MatchDecorator, ViewPlugin } from '@codemirror/view';
import { foldedRanges, foldEffect, foldService, StreamLanguage, unfoldEffect } from '@codemirror/language';
import { closeSearchPanel, getSearchQuery, openSearchPanel, searchPanelOpen, setSearchQuery } from '@codemirror/search';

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

// Mark leading pairs of spaces only in the viewport. The source text stays untouched.
const guide = Decoration.mark({ class: 'cm-subscription-indent' });
const indents = new MatchDecorator({
  regexp: /^ {2,}/g,
  decorate(add, from, to) {
    for (let pos = from; pos + 2 <= to; pos += 2) add(pos, pos + 2, guide);
  },
});

export const documentTheme = [
  ViewPlugin.define(view => ({
    decorations: indents.createDeco(view),
    update(update) {
      this.decorations = indents.updateDeco(update, this.decorations);
    },
  }), { decorations: plugin => plugin.decorations }),
  EditorView.theme({
    '&.cm-editor': { backgroundColor: 'transparent' },
    // Resolve the line height on the scroller so the smaller line numbers share the code's baseline.
    '&.cm-editor .cm-scroller': { lineHeight: '1.65em' },
    // The sticky gutter must cover code scrolling underneath it.
    '&.cm-editor .cm-gutters, &.cm-editor .cm-activeLineGutter': { backgroundColor: 'var(--color-surface)' },
    '&.cm-editor .cm-lineNumbers': { color: 'var(--color-text-faint)', fontSize: 'var(--text-xs)' },
    '&.cm-editor .cm-lineNumbers .cm-activeLineGutter': { color: 'var(--foreground)' },
    '&.cm-editor .cm-line': { paddingInlineStart: '12px' },
    '.cm-subscription-indent': { boxShadow: 'inset 1px 0 var(--border)' },
    '&:not(.cm-focused) .cm-activeLine': { backgroundColor: 'transparent' },
    '&.cm-editor .cm-foldPlaceholder': {
      padding: '0 5px', color: 'var(--primary)', background: 'var(--accent)', border: 'none', borderRadius: '4px',
    },
    '&.cm-editor .cm-panels.cm-panels-top': { top: '8px' },
    '@media (max-width: 639.98px)': {
      'div.cm-panels.cm-panels-top': { position: 'static', width: '100%' },
    },
  }),
];

/** Keep positions in memory for the exact file that produced them. Search follows the client switch. */
export function rememberDocument(view: EditorView) {
  const { doc, selection } = view.state;
  const effects: StateEffect<unknown>[] = [view.scrollSnapshot()];
  foldedRanges(view.state).between(0, doc.length, (from, to) => {
    effects.push(foldEffect.of({ from, to }));
  });
  return { doc, effects, selection };
}

export function rememberSearch(view: EditorView) {
  return { open: searchPanelOpen(view.state), query: getSearchQuery(view.state) };
}

export function restoreDocument(
  view: EditorView, position: ReturnType<typeof rememberDocument> | undefined, find: ReturnType<typeof rememberSearch>,
) {
  if (position && view.state.doc.eq(position.doc)) {
    view.dispatch({ effects: position.effects, selection: position.selection });
  }
  if (find.open) openSearchPanel(view);
  view.dispatch({ effects: setSearchQuery.of(find.query) });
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
