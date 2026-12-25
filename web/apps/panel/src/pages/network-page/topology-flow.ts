import type { Edge, Node } from '@xyflow/react';
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';

import { Position } from '@xyflow/react';

import type { Line } from './routing-graph';
import type { NetLink, NetModel } from './network-model';
import type { Course, Inlet, Positions, Sheet } from './topology-layout';

import { heightOf, widthOf } from './topology-layout';

export type PlaceNode = Node<{ content: ReactNode; inlets: Inlet[] }, 'place'>;
export type RouteEdge = Edge<{
  line: Line;
  model: NetModel;
  label: string;
  course: Course;
  links: NetLink[];
  invalid: boolean;
  conflict: boolean;
  rank: boolean;
  reorderable: boolean;
  drop: boolean;
  dim: boolean;
  lit: boolean;
  pressed: boolean;
  onOpen: (event: ReactMouseEvent) => void;
}, 'route'>;

export function placeNode(
  id: string, sheet: Sheet, positions: Positions, content: ReactNode, selected: boolean, inlets: Inlet[] = [],
): PlaceNode {
  const width = widthOf(id);
  const height = heightOf(sheet, id);
  return {
    id, type: 'place', position: positions.get(id)!, width, height, selected, data: { content, inlets },
    measured: { width, height },
    handles: [
      { type: 'source', position: Position.Right, x: width, y: height / 2, width: 0, height: 0 },
      { type: 'target', position: Position.Left, x: 0, y: 0, width, height },
      ...inlets.map(({ id, y }) => ({
        id, type: 'target' as const, position: Position.Left, x: 0, y, width: 0, height: 0,
      })),
    ],
  };
}

export function routeEdge(data: NonNullable<RouteEdge['data']>): RouteEdge {
  const { line, pressed } = data;
  return {
    id: line.key, source: line.unit, target: line.to, selected: pressed, data,
    type: 'route', selectable: false, reconnectable: 'target',
    domAttributes: { 'aria-hidden': true },
    targetHandle: data.course.inlet?.id,
  };
}
