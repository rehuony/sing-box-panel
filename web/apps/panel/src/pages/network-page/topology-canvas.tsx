import type { RefObject } from 'react';
import type { ConnectionLineComponentProps, EdgeProps, NodeProps, Viewport } from '@xyflow/react';

import { cn } from '@shared/lib/utils';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { EdgeLabelRenderer, Handle, Position, ReactFlow, SelectionMode, useReactFlowStoreApi, ViewportPortal } from '@xyflow/react';

import { getReducedMotionSnapshot } from '@/hooks/use-prefers-reduced-motion';

import type { Positions } from './topology-layout';
import type { PlaceNode, RouteEdge } from './topology-flow';

import { loadWidth } from './link-lights';
import { LineLabel } from './topology-sheet';
import { curveTo, drawCourse, isLabel, isLane } from './topology-layout';
import './topology-canvas.css';

function PlaceNodeView({ data }: NodeProps<PlaceNode>) {
  return (
    <div onClick={event => event.stopPropagation()}>
      {data.content}
      <Handle className='topology-target' isConnectableStart={false} position={Position.Left} type='target' />
      {data.inlets.map(({ id, y }) => (
        <Handle
          className='topology-port pointer-events-none!'
          id={id}
          isConnectableStart={false}
          key={id}
          position={Position.Left}
          style={{ top: y }}
          type='target'
        />
      ))}
    </div>
  );
}

/**
 * Live coordinates come from React Flow. Neither the graph nor its layout
 * is rebuilt while the pointer moves.
 */
function RouteEdgeView({ data, sourceX, sourceY, targetX, targetY }: EdgeProps<RouteEdge>) {
  const { line, course, links, label, onOpen, model, lit, pressed, dim, conflict, invalid } = data!;
  const path = drawCourse(course, sourceX, sourceY, targetX, targetY);
  const broken = invalid || links.some(link => link.broken);
  const rate = links.reduce((sum, link) => ({
    download: sum.download + (link.rate?.download ?? 0),
    upload: sum.upload + (link.rate?.upload ?? 0),
  }), { download: 0, upload: 0 });
  const marker = broken ? 'warning' : lit ? 'accent' : 'line';
  return (
    <>
      <path
        className={cn(
          'fill-none [stroke-linecap:round] [stroke-linejoin:round] transition-opacity duration-150 ease-out',
          broken ? '[stroke:var(--color-warning)] [stroke-dasharray:3_5]' : lit ? '[stroke:var(--color-primary)]' : '[stroke:var(--color-map-line)]',
          dim ? 'opacity-15' : lit ? 'opacity-100' : 'opacity-65',
        )}
        d={path.d}
        data-line-path={line.key}
        markerEnd={`url(#topology-arrow-${marker})`}
        strokeWidth={(lit ? 2.25 : 1.5) + loadWidth(rate)}
      />
      <path
        className='pointer-events-auto cursor-pointer fill-none [stroke-width:14] [stroke:transparent]'
        d={path.d}
        onClick={onOpen}
      />
      <EdgeLabelRenderer>
        <LineLabel
          conflict={conflict}
          reorderable={data!.reorderable}
          drop={data!.drop}
          dim={dim}
          highlight={lit}
          label={label}
          line={line}
          model={model}
          on={pressed}
          onClick={onOpen}
          style={{ transform: `translate(${path.label.x}px,${path.label.y}px)`, width: path.label.w }}
        />
      </EdgeLabelRenderer>
    </>
  );
}

function ConnectionPreview({ fromX, fromY, toX, toY, connectionStatus, toNode }: ConnectionLineComponentProps) {
  const targetX = toNode?.internals.positionAbsolute.x ?? toX;
  const path = curveTo([fromX, fromY], [targetX, toY]);
  return (
    <path
      className={cn('fill-none [stroke-dasharray:5_4]', connectionStatus === 'invalid' ? 'stroke-destructive' : 'stroke-primary')}
      d={`M${fromX} ${fromY}${path.d}`}
      strokeWidth={1.75}
    />
  );
}

const nodeTypes = { place: PlaceNodeView };
const edgeTypes = { route: RouteEdgeView };

export function TopologyCanvas({
  nodes, edges, positions, lightsRef, panning, onBackground, onBox, onDrag, onDrop,
  onStart, onEnd, onConnect, canConnect, onMove, onNavigate,
}: {
  nodes: PlaceNode[];
  positions: Positions;
  edges: RouteEdge[];
  lightsRef: RefObject<HTMLDivElement | null>;
  panning: boolean;
  onBackground: () => void;
  onBox: (ids: Set<string>) => void;
  onDrag: (event: MouseEvent | TouchEvent, ids: string[]) => void;
  onDrop: (event: MouseEvent | TouchEvent, moved: Positions | null) => boolean;
  onStart: (from: string) => void;
  onEnd: () => void;
  onConnect: (source: string, target: string, key?: string) => void;
  canConnect: (source: string, target: string) => boolean;
  onMove: (viewport: Viewport) => void;
  onNavigate: () => void;
}) {
  const { optionsStore } = useReactFlowStoreApi();
  const [middleDown, setMiddleDown] = useState(false);
  const [moving, setMoving] = useState<Positions | null>(null);
  const [layout, setLayout] = useState(positions);
  const [origin, setOrigin] = useState<Positions | null>(null);
  const selectingBoxRef = useRef<Set<string> | null>(null);
  const draggingRef = useRef(false);
  const canceledRef = useRef(false);
  const wiringRef = useRef(false);

  // Start a new layout at the current card positions before the first paint.
  // On drop the pointer already moved them there, so there is nothing to animate.
  if (positions !== layout) {
    const from: Positions = new Map();
    if (!getReducedMotionSnapshot()) {
      for (const [id, point] of positions) {
        const before = moving?.get(id) ?? layout.get(id);
        if (!before || isLabel(id) || isLane(id) || (before.x === point.x && before.y === point.y)) continue;
        from.set(id, before);
      }
    }
    setLayout(positions);
    setOrigin(from.size ? from : null);
    setMoving(from.size ? from : null);
  }
  useLayoutEffect(() => {
    if (!origin) return;
    const start = performance.now();
    let frameID: number;
    const tick = (now: number) => {
      const progress = Math.min(1, Math.max(0, (now - start) / 360));
      if (progress === 1) {
        setMoving(null);
        setOrigin(null);
        return;
      }
      const k = (1 - progress) ** 3;
      const frame: Positions = new Map();
      for (const [id, from] of origin) {
        const to = positions.get(id)!;
        frame.set(id, { x: to.x + (from.x - to.x) * k, y: to.y + (from.y - to.y) * k });
      }
      setMoving(frame);
      frameID = requestAnimationFrame(tick);
    };
    frameID = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameID);
  }, [origin, positions]);

  // Register before D3 captures mouseup on window. A press without movement
  // never starts a React Flow drag, so it has no onMoveEnd.
  useEffect(() => {
    const release = () => setMiddleDown(false);
    const up = (event: MouseEvent) => {
      if (event.button === 1) release();
    };
    window.addEventListener('mouseup', up, true);
    window.addEventListener('pointercancel', release, true);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('mouseup', up, true);
      window.removeEventListener('pointercancel', release, true);
      window.removeEventListener('blur', release);
    };
  }, []);

  useEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setMiddleDown(false);
      if (!(draggingRef.current || wiringRef.current || selectingBoxRef.current)) return;
      event.preventDefault();
      canceledRef.current = true;
      setMoving(null);
      if (selectingBoxRef.current) onBox(new Set());
      if (wiringRef.current) {
        optionsStore.getState().cancelConnection();
        onEnd();
      }
    };
    window.addEventListener('keydown', cancel, true);
    return () => window.removeEventListener('keydown', cancel, true);
  });

  return (
    <ReactFlow<PlaceNode, RouteEdge>
      autoPanOnNodeFocus={false}
      className={cn('topology-flow', (panning || middleDown) && 'topology-hand')}
      connectionDragThreshold={4}
      connectionLineComponent={ConnectionPreview}
      connectionRadius={12}
      connectOnClick={false}
      deleteKeyCode={null}
      disableKeyboardA11y
      edges={edges}
      edgesFocusable={false}
      edgeTypes={edgeTypes}
      isValidConnection={({ source, target }) => !canceledRef.current && canConnect(source, target)}
      maxZoom={2}
      minZoom={0.1}
      multiSelectionKeyCode={null}
      nodeDragThreshold={4}
      nodes={moving
        ? nodes.map((node) => {
            const position = moving.get(node.id);
            return position ? { ...node, position, dragging: draggingRef.current } : node;
          })
        : nodes}
      nodesFocusable={false}
      nodeTypes={nodeTypes}
      onConnect={({ source, target }) => {
        if (!canceledRef.current) onConnect(source, target);
      }}
      onConnectEnd={() => {
        wiringRef.current = false;
        onEnd();
      }}
      onConnectStart={(_, { nodeId }) => {
        canceledRef.current = false;
        wiringRef.current = true;
        if (nodeId) onStart(nodeId);
      }}
      onMouseDownCapture={(event) => {
        if (!panning && event.button === 1) setMiddleDown(true);
      }}
      onMove={(_, viewport) => onMove(viewport)}
      onMoveStart={(event) => {
        if (event) onNavigate();
      }}
      onNodeDragStart={() => {
        canceledRef.current = false;
        setOrigin(null);
        setMoving(null);
        draggingRef.current = true;
      }}
      onNodeDrag={(event, _, items) => {
        if (!canceledRef.current) onDrag(event, items.map(item => item.id));
      }}
      onNodeDragStop={(event, _, items) => {
        draggingRef.current = false;
        setMoving(null);
        const moved = canceledRef.current ? null : new Map(items.map(({ id, position }) => [id, position]));
        if (onDrop(event, moved) && moved) setLayout(new Map([...positions, ...moved]));
      }}
      onNodesChange={(changes) => {
        if (canceledRef.current) return;
        const updates = changes.getByType('position');
        if (draggingRef.current && updates.length) {
          setMoving((before) => {
            const next = new Map(before);
            for (const { id, position } of updates) {
              if (position) next.set(id, position);
            }
            return next;
          });
        }
        if (selectingBoxRef.current) {
          const selection = changes.getByType('select');
          if (!selection.length) return;
          const next = new Set(selectingBoxRef.current);
          for (const { id, selected } of selection) {
            if (selected) next.add(id);
            else next.delete(id);
          }
          selectingBoxRef.current = next;
          onBox(next);
        }
      }}
      onPaneClick={panning ? undefined : onBackground}
      onReconnect={(edge, { source, target }) => {
        if (!canceledRef.current) onConnect(source, target, edge.id);
      }}
      onSelectionStart={() => {
        canceledRef.current = false;
        selectingBoxRef.current = new Set();
        onBox(selectingBoxRef.current);
      }}
      onSelectionEnd={() => {
        selectingBoxRef.current = null;
      }}
      panOnDrag={panning ? true : [1]}
      proOptions={{ hideAttribution: true }}
      reconnectRadius={8}
      selectNodesOnDrag={false}
      selectionKeyCode={null}
      selectionMode={SelectionMode.Partial}
      selectionOnDrag={!panning}
    >
      <svg aria-hidden className='pointer-events-none absolute' height='0' width='0'>
        <defs>
          {(['line', 'warning', 'accent'] as const).map(kind => (
            <marker id={`topology-arrow-${kind}`} key={kind} markerHeight='12' markerUnits='userSpaceOnUse' markerWidth='12' orient='auto' refX='10' refY='6' viewBox='0 0 12 12'>
              <path
                d='M3 1.5 9 6 3 10.5'
                fill='none'
                stroke={{ accent: 'var(--color-primary)', line: 'var(--color-map-line)', warning: 'var(--color-warning)' }[kind]}
                strokeLinecap='round'
                strokeLinejoin='round'
                strokeWidth={kind === 'accent' ? 2.25 : 1.75}
              />
            </marker>
          ))}
        </defs>
      </svg>
      <ViewportPortal>
        <div aria-hidden className='pointer-events-none absolute top-0 left-0' ref={lightsRef} />
      </ViewportPortal>
    </ReactFlow>
  );
}
