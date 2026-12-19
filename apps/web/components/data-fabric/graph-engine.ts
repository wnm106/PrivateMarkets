import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  graphClusters,
  linkShape,
  linkShapes,
  longDate,
  pointLabel,
  type GraphClusters,
  type LinkShape,
  sliceGraph,
  type KgNode,
  type DataFabric,
  type SliceEdge,
  type SliceNode,
} from '@tapestrai/graphql/src/lib/data-fabric-model';
import { groupIndex, hex, nodeColor, relationshipColor, type ColorBy, type SizeBy, type ViewMode } from './palette';

/**
 * The three.js scene behind the Data Fabric pop-out. It draws one DataFabric in
 * three projections of the same records and links:
 *
 * - network: a force-directed graph in true 3D, links coloured by relationship type;
 * - strata: one plane per source, a record on the plane of the source that supplied most of
 *   its values and on the others as a ghost, joined by a pillar (the golden record, fused);
 * - timeline: height is the date the record's first link began, with a plane that moves with
 *   the time slider.
 *
 * It holds no text of its own: labels, tooltips and the inspector are React's. It tells React
 * what was picked, hovered or right-clicked, and React tells it what to show.
 */

export interface EngineOptions {
  mode: ViewMode;
  at: string;
  previous: string;
  /** The slider's stops, oldest first. */
  points: readonly string[];
  diff: boolean;
  colorBy: ColorBy;
  sizeBy: SizeBy;
  hiddenLinkTypes: ReadonlySet<string>;
  showLabels: boolean;
  showGroupLabels: boolean;
  showPulses: boolean;
  showGrid: boolean;
  autoRotate: boolean;
  physics: boolean;
  query: string;
  /**
   * Keeps only one thing's neighbourhood. With `incident`, only the lines that touch it and what they
   * join: everything unrelated is hidden until the choice is cleared. Without, `hops` steps out, with
   * the lines among them.
   */
  isolate: { id: string; hops: 1 | 2; incident?: boolean } | null;
  selected: GraphPick | null;
  layerGap: number;
  /** Entity types the types-level graph may draw; null shows every type. */
  visibleDomains: ReadonlySet<string> | null;
}

export interface GraphPick {
  kind: 'node' | 'edge';
  id: string;
}

export interface EngineEvents {
  select: (pick: GraphPick | null) => void;
  context: (pick: GraphPick, x: number, y: number) => void;
  hover: (pick: (GraphPick & { x: number; y: number }) | null) => void;
  stats: (stats: { entities: number; links: number }) => void;
  camera: (camera: { azimuth: number; elevation: number; distance: number }) => void;
}

interface Sim {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
}

interface NodeEntry {
  group: THREE.Group;
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  halo: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
  label: HTMLDivElement;
  shown: string;
}

interface ViewNode {
  node: SliceNode;
  radius: number;
  color: string;
  shape: number;
  match: boolean;
  links: number;
}

interface Plane {
  key: string;
  label: string;
  sub: string;
  color: string;
}

interface Tag {
  el: HTMLDivElement;
  at: THREE.Vector3;
}

interface EnvelopeTag extends Tag {
  title: string;
  sub: string;
}

const BACKGROUND = new THREE.Color(0xf8fafc);
const SEGMENTS = 14;
const MAX_PLANES = 5;
/** Padding between a sphere's outermost node and its translucent surface. */
const ENVELOPE_PAD = 34;
/** Minimum empty space kept between the surfaces of the closest two spheres. */
const MIN_SPHERE_GAP = 40;
const MIN_RECORD_SPHERE_GAP = 28;
/** The opening camera angle, also the plane on which spheres are kept visually apart. */
const VIEW_DIRECTION = new THREE.Vector3(0.6, 0.45, 0.66).normalize();
const VIEW_RIGHT = new THREE.Vector3(0, 1, 0).cross(VIEW_DIRECTION).normalize();
const VIEW_UP = new THREE.Vector3().crossVectors(VIEW_DIRECTION, VIEW_RIGHT).normalize();

const SHAPES: THREE.BufferGeometry[] = [
  new THREE.SphereGeometry(1, 28, 20),
  new THREE.BoxGeometry(1.55, 1.55, 1.55),
  new THREE.OctahedronGeometry(1.22, 0),
  new THREE.DodecahedronGeometry(1.18, 0),
  new THREE.CylinderGeometry(0.95, 0.95, 1.35, 20),
];
const HALO = new THREE.TorusGeometry(1.48, 0.08, 12, 36);
const ARROW = (() => {
  const cone = new THREE.ConeGeometry(2.4, 7, 12);
  cone.rotateX(Math.PI / 2);
  return cone;
})();
/**
 * The split end of a line on its many side: two thin prongs from one point on the line, spread to
 * where they meet the node, like a flat crow's foot. Drawn in the x-z plane and turned each frame to
 * face the camera, so it always reads as a split and never as a tangle. The prongs meet the node at
 * z = 0; the point they spread from is behind them, on the line.
 */
const FORK = (() => {
  const length = 10;
  const spread = 4.5;
  const apex = new THREE.Vector3(0, 0, -length);
  const yAxis = new THREE.Vector3(0, 1, 0);
  const prongs = [-spread, spread].map((x) => {
    const end = new THREE.Vector3(x, 0, 0);
    const along = new THREE.Vector3().subVectors(end, apex);
    const prong = new THREE.CylinderGeometry(0.55, 0.55, along.length(), 6);
    prong.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(yAxis, along.clone().normalize()));
    prong.translate((apex.x + end.x) / 2, (apex.y + end.y) / 2, (apex.z + end.z) / 2);
    return prong;
  });
  const fork = mergeGeometries(prongs);
  prongs.forEach((prong) => prong.dispose());
  return fork;
})();
const PULSE = new THREE.SphereGeometry(2, 10, 10);
const UNIT_SPHERE = new THREE.SphereGeometry(1, 22, 16);
const UNIT_WIRE = new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(1, 1));
const GHOST = new THREE.SphereGeometry(2.8, 10, 10);

const DAY = 86_400_000;

function days(date: string): number {
  return Date.parse(`${date.slice(0, 10)}T00:00:00Z`) / DAY;
}

export class GraphEngine {
  private readonly container: HTMLElement;
  private readonly labels: HTMLElement;
  private readonly events: EngineEvents;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(46, 1, 1, 12000);
  private readonly controls: OrbitControls;
  private readonly clock = new THREE.Clock();
  private readonly guides = new THREE.Group();
  private readonly backdrop = new THREE.Group();
  private readonly envelopes = new THREE.Group();
  private readonly nodesGroup = new THREE.Group();
  private readonly edgeLines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private arrows!: THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private pulses!: THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private forks!: THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  /** Each relationship type's ends (one or many) and whether it is declared both ways. */
  private shapes = new Map<string, LinkShape>();
  private readonly raycaster = new THREE.Raycaster();
  private readonly resize: ResizeObserver;

  private graph: DataFabric | null = null;
  private options: EngineOptions;
  private sims = new Map<string, Sim>();
  private entries = new Map<string, NodeEntry>();
  private envelope = new Map<string, { fill: THREE.Mesh; wire: THREE.LineSegments }>();
  private envelopeTags = new Map<string, EnvelopeTag>();
  private tags: Tag[] = [];
  private planes: Plane[] = [];
  private clusters: GraphClusters | null = null;
  /** Each node's sphere: a parent entity type in its category, or the rest of that category. */
  private groupOf = new Map<string, string>();
  private domainOf = new Map<string, string>();
  private view: { nodes: ViewNode[]; edges: SliceEdge[] } = { nodes: [], edges: [] };
  private slots: Array<{ edge: SliceEdge; a: THREE.Vector3; b: THREE.Vector3 }> = [];
  private edgeCapacity = 0;
  private alpha = 1;
  private frame = 0;
  private raf = 0;
  private disposed = false;
  private backdropDirty = true;
  private tween: { fromTarget: THREE.Vector3; toTarget: THREE.Vector3; fromCam: THREE.Vector3; toCam: THREE.Vector3; t: number } | null = null;
  private hovered: GraphPick | null = null;
  private dragging: string | null = null;
  private down = { x: 0, y: 0, button: -1 };
  private moved = false;
  private dragPlane = new THREE.Plane();
  private lastStats = '';

  constructor(container: HTMLElement, labels: HTMLElement, options: EngineOptions, events: EngineEvents) {
    this.container = container;
    this.labels = labels;
    this.events = events;
    this.options = options;

    this.scene.background = BACKGROUND;
    this.scene.fog = new THREE.FogExp2(0xf8fafc, 0.00012);
    this.camera.position.set(420, 310, 460);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    container.insertBefore(this.renderer.domElement, labels);

    const hemi = new THREE.HemisphereLight(0xffffff, 0xcbd5e1, 1.35);
    hemi.position.set(0, 600, 0);
    const key = new THREE.DirectionalLight(0xffffff, 1.15);
    key.position.set(350, 520, 420);
    const fill = new THREE.DirectionalLight(0xe0f2fe, 0.55);
    fill.position.set(-400, -250, -320);
    this.scene.add(hemi, key, fill);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.rotateSpeed = 0.85;
    this.controls.minDistance = 90;
    this.controls.maxDistance = 7000;
    this.controls.maxPolarAngle = Math.PI;
    this.controls.autoRotateSpeed = 1.2;

    const grid = new THREE.GridHelper(900, 24, 0x94a3b8, 0xe2e8f0);
    grid.position.y = -240;
    const gridMaterial = grid.material as THREE.Material;
    gridMaterial.transparent = true;
    gridMaterial.opacity = 0.55;
    this.guides.add(grid);
    this.scene.add(this.guides, this.backdrop, this.envelopes, this.nodesGroup);

    this.edgeLines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true }));
    this.edgeLines.frustumCulled = false;
    this.scene.add(this.edgeLines);
    this.rebuildInstanced(1);

    this.raycaster.params.Line = { threshold: 6 };
    const canvas = this.renderer.domElement;
    canvas.addEventListener('pointerdown', this.onDown);
    canvas.addEventListener('pointermove', this.onMove);
    canvas.addEventListener('contextmenu', this.onContext);
    canvas.addEventListener('pointerleave', this.onLeave);
    window.addEventListener('pointerup', this.onUp);
    window.addEventListener('pointermove', this.onDrag);

    this.resize = new ResizeObserver(() => this.fit());
    this.resize.observe(container);
    this.fit();
    this.applyStatic();
    this.raf = requestAnimationFrame(this.loop);
  }

  // ---- data and options -----------------------------------------------------------------

  setGraph(graph: DataFabric) {
    this.graph = graph;
    this.clusters = graphClusters(graph);
    this.groupOf = new Map(graph.nodes.map((node) => [node.id, this.clusters!.of(node.domainCode).key]));
    this.domainOf = new Map(graph.nodes.map((node) => [node.id, node.domainCode]));
    this.sims = new Map();
    this.clearEnvelopeTags();
    const groups = this.clusters.list.map((cluster) => cluster.key);
    const groupIndex = new Map(groups.map((key, index) => [key, index]));
    // Spread the parent groups around a ring scaled to how many there are, with each group's own types near one another.
    const types = graph.level === 'types';
    const spread = (types ? 150 : 110) + Math.sqrt(Math.max(1, groups.length)) * (types ? 40 : 26);
    graph.nodes.forEach((node, idx) => {
      const g = Math.max(0, groupIndex.get(this.groupOf.get(node.id) ?? '') ?? 0);
      const angle = (g / Math.max(1, groups.length)) * Math.PI * 2;
      const phi = Math.acos(1 - 2 * ((idx + 0.5) / graph.nodes.length));
      const theta = Math.PI * (1 + Math.sqrt(5)) * idx;
      const r = 50 + (idx % 3) * 22;
      this.sims.set(node.id, {
        x: Math.cos(angle) * spread + r * Math.sin(phi) * Math.cos(theta),
        y: ((g % 3) - 1) * 70 + r * Math.cos(phi),
        z: Math.sin(angle) * spread + r * Math.sin(phi) * Math.sin(theta),
        vx: 0, vy: 0, vz: 0,
      });
    });
    this.planes = this.sourcePlanes(graph);
    this.edgeCapacity = graph.edges.length;
    const positions = new Float32Array(Math.max(1, graph.edges.length) * SEGMENTS * 2 * 3);
    const colors = new Float32Array(positions.length);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3).setUsage(THREE.DynamicDrawUsage));
    this.edgeLines.geometry.dispose();
    this.edgeLines.geometry = geometry;
    this.shapes = linkShapes(graph.linkTypes);
    this.rebuildInstanced(Math.max(1, graph.edges.length));
    this.entries.forEach((entry) => this.dropEntry(entry));
    this.entries.clear();
    this.alpha = 1;
    this.recompute();
    // Settle the layout before the first frame so the picture opens still, not mid-collapse.
    for (let i = 0; i < 360; i++) this.step(true);
    this.alpha = 0.12;
    this.backdropDirty = true;
    this.frameAll();
  }

  setOptions(next: Partial<EngineOptions>) {
    const before = this.options;
    this.options = { ...before, ...next };
    const o = this.options;
    const shapeChanged = o.mode !== before.mode || o.layerGap !== before.layerGap || o.at !== before.at || o.diff !== before.diff;
    const dataChanged =
      o.at !== before.at || o.previous !== before.previous || o.diff !== before.diff || o.colorBy !== before.colorBy ||
      o.sizeBy !== before.sizeBy || o.hiddenLinkTypes !== before.hiddenLinkTypes || o.visibleDomains !== before.visibleDomains ||
      o.isolate !== before.isolate || o.query !== before.query;
    // A choice cleared or a filter lifted from outside the canvas (a button, the detail panel) leaves
    // the pointer where it was: forget what it was over, so nothing stays highlighted and the rest dimmed.
    if ((before.selected && !o.selected) || (before.isolate && !o.isolate) || before.isolate?.id !== o.isolate?.id) {
      this.hovered = null;
      this.events.hover(null);
    }
    if (dataChanged) this.recompute();
    if (shapeChanged || dataChanged) this.backdropDirty = true;
    if (o.mode !== before.mode && o.mode === 'network') this.alpha = Math.max(this.alpha, 0.5);
    this.applyStatic();
  }

  private applyStatic() {
    this.guides.visible = this.options.showGrid;
    this.controls.autoRotate = this.options.autoRotate;
  }

  private rebuildInstanced(capacity: number) {
    for (const old of [this.arrows, this.pulses, this.forks]) {
      if (!old) continue;
      this.scene.remove(old);
      old.material.dispose();
      old.dispose();
    }
    // A line has a mark at each end and, when it is two-way, dots going each way: two of each per line.
    this.arrows = new THREE.InstancedMesh(ARROW, new THREE.MeshBasicMaterial({ color: 0xffffff }), capacity * 2);
    this.pulses = new THREE.InstancedMesh(PULSE, new THREE.MeshBasicMaterial({ color: 0xffffff }), capacity * 2);
    this.forks = new THREE.InstancedMesh(FORK, new THREE.MeshBasicMaterial({ color: 0xffffff }), capacity * 2);
    for (const mesh of [this.arrows, this.pulses, this.forks]) {
      mesh.frustumCulled = false;
      mesh.count = 0;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.scene.add(mesh);
    }
  }

  /** The records and links to draw on the slider's date, after the filters and any isolation. */
  private recompute() {
    const graph = this.graph;
    if (!graph) return;
    const o = this.options;
    const slice = sliceGraph(graph, o.at, o.previous, o.diff);
    let edges = slice.edges.filter((edge) => !o.hiddenLinkTypes.has(edge.code));
    if (o.visibleDomains) {
      edges = edges.filter((edge) =>
        o.visibleDomains!.has(this.domainOf.get(edge.parentId) ?? '') && o.visibleDomains!.has(this.domainOf.get(edge.childId) ?? ''));
    }
    let ids = new Set(edges.flatMap((edge) => [edge.parentId, edge.childId]));
    if (o.isolate?.incident) {
      const chosen = o.isolate.id;
      edges = edges.filter((edge) => edge.parentId === chosen || edge.childId === chosen);
      // A chosen type with nothing live on this date leaves nothing to draw, not the whole graph.
      ids = new Set(edges.flatMap((edge) => [edge.parentId, edge.childId]));
    } else if (o.isolate && ids.has(o.isolate.id)) {
      const keep = new Set([o.isolate.id]);
      let frontier = new Set(keep);
      for (let hop = 0; hop < o.isolate.hops; hop++) {
        const next = new Set<string>();
        for (const edge of edges) {
          if (frontier.has(edge.parentId) && !keep.has(edge.childId)) { keep.add(edge.childId); next.add(edge.childId); }
          if (frontier.has(edge.childId) && !keep.has(edge.parentId)) { keep.add(edge.parentId); next.add(edge.parentId); }
        }
        frontier = next;
      }
      edges = edges.filter((edge) => keep.has(edge.parentId) && keep.has(edge.childId));
      ids = keep;
    }
    const links = new Map<string, number>();
    for (const edge of edges) {
      const bump = edge.status === 'ended' ? 0 : 1;
      links.set(edge.parentId, (links.get(edge.parentId) ?? 0) + bump);
      links.set(edge.childId, (links.get(edge.childId) ?? 0) + bump);
    }
    const query = o.query.trim().toLowerCase();
    const nodes = slice.nodes.filter((node) => ids.has(node.id)).map((node): ViewNode => {
      const domain = graph.domains.find((item) => item.code === node.domainCode);
      const count = links.get(node.id) ?? 0;
      // An entity type is drawn larger than a record, and by how many records it has when asked, on a log scale.
      const types = graph.level === 'types';
      const size = types
        ? o.sizeBy === 'records' ? 11 + Math.log10(1 + (node.records ?? 0)) * 6
          : o.sizeBy === 'values' ? 12 + Math.sqrt(node.valueCount) * 2
            : o.sizeBy === 'clientLinks' ? 11 + Math.log10(1 + node.degree) * 6
              : 11 + Math.sqrt(count) * 5
        : o.sizeBy === 'values' ? 7 + Math.sqrt(node.valueCount) * 1.6
          : o.sizeBy === 'clientLinks' ? 7 + Math.sqrt(node.degree) * 1.6
            : 7 + Math.sqrt(count) * 3.6;
      return {
        node,
        radius: Math.min(types ? 34 : 26, size),
        color: nodeColor(graph, node, o.colorBy),
        shape: groupIndex(graph, node.domainCode) % SHAPES.length,
        match: !query || node.name.toLowerCase().includes(query) || node.code.toLowerCase().includes(query) || (domain?.name ?? '').toLowerCase().includes(query),
        links: count,
      };
    });
    this.view = { nodes, edges };
    // A hover left over from before the picture changed (a filter hid it) would highlight it and dim the rest.
    const held = this.hovered;
    if (held && (held.kind === 'node' ? !nodes.some((vn) => vn.node.id === held.id) : !edges.some((edge) => edge.id === held.id))) {
      this.hovered = null;
      this.events.hover(null);
    }
    const stats = `${nodes.length}/${edges.filter((edge) => edge.status !== 'ended').length}`;
    if (stats !== this.lastStats) {
      this.lastStats = stats;
      this.events.stats({ entities: nodes.length, links: edges.filter((edge) => edge.status !== 'ended').length });
    }
  }

  private sourcePlanes(graph: DataFabric): Plane[] {
    const top = [...graph.sources].sort((a, b) => b.values - a.values).slice(0, MAX_PLANES).sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999));
    const planes: Plane[] = top.map((source) => ({
      key: source.code,
      label: source.name,
      sub: `${source.values.toLocaleString('en-US')} values · rank ${source.rank ?? 'none'}`,
      color: nodeColor(graph, { sources: [{ sourceCode: source.code, values: 1 }] } as never, 'source'),
    }));
    const covered = new Set(top.map((source) => source.code));
    if (graph.nodes.some((node) => !node.sources.some((use) => covered.has(use.sourceCode)))) {
      planes.push({ key: '', label: 'No source values', sub: 'records with no value from these sources', color: '#94a3b8' });
    }
    return planes;
  }

  /** The plane of the source that supplied most of the record's values, else the plane for records with none. */
  private planeOf(node: KgNode): number {
    const first = node.sources.map((use) => this.planes.findIndex((plane) => plane.key === use.sourceCode)).find((at) => at >= 0);
    return first ?? Math.max(0, this.planes.length - 1);
  }

  private timeY(date: string): number {
    const points = this.options.points;
    const start = days(points[0]);
    const span = Math.max(1, days(points[points.length - 1]) - start);
    const t = Math.min(1, Math.max(0, (days(date) - start) / span));
    return -190 + 380 * t;
  }

  private target(node: KgNode): THREE.Vector3 {
    const sim = this.sims.get(node.id);
    if (!sim) return new THREE.Vector3();
    const o = this.options;
    if (o.mode === 'strata') {
      const plane = this.planeOf(node);
      return new THREE.Vector3(sim.x * 0.9, ((this.planes.length - 1) / 2 - plane) * o.layerGap, sim.z * 0.9);
    }
    if (o.mode === 'timeline') return new THREE.Vector3(sim.x * 0.85, this.timeY(node.since), sim.z * 0.85);
    return new THREE.Vector3(sim.x, sim.y, sim.z);
  }

  // ---- physics ---------------------------------------------------------------------------

  private step(force = false) {
    if (!force && (this.options.mode !== 'network' || !this.options.physics)) return;
    if (this.alpha < 0.003 && !this.dragging) return;
    // The first settling lays out every record the graph holds, so one that joins later on the slider arrives in place.
    const everything = force && this.graph;
    const ids = everything ? this.graph!.nodes.map((node) => node.id) : this.view.nodes.map((vn) => vn.node.id);
    const springs: Array<{ parentId: string; childId: string }> = everything ? this.graph!.edges : this.view.edges;
    const live = ids.map((id) => ({ id, sim: this.sims.get(id)! })).filter((item) => item.sim);
    const alpha = this.alpha;
    // A handful of entity types sit further apart than a hundred records do.
    const types = this.graph?.level === 'types';
    const repel = types ? 9000 : 5200;
    const rest = types ? 170 : 115;
    for (let i = 0; i < live.length; i++) {
      const a = live[i].sim;
      const groupA = this.groupOf.get(live[i].id);
      for (let j = i + 1; j < live.length; j++) {
        const b = live[j].sim;
        const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
        const d2 = dx * dx + dy * dy + dz * dz + 1;
        const d = Math.sqrt(d2);
        const sameGroup = groupA === this.groupOf.get(live[j].id);
        // Within a sphere nodes pack more gently; between spheres they push apart more, leaving gaps for the links to read.
        const push = ((repel * (sameGroup ? 0.9 : 1.3)) / d2) * alpha;
        const fx = (dx / d) * push, fy = (dy / d) * push, fz = (dz / d) * push;
        a.vx += fx; a.vy += fy; a.vz += fz;
        b.vx -= fx; b.vy -= fy; b.vz -= fz;
        if (sameGroup) {
          const pull = (types ? 0.0018 : 0.002) * alpha;
          a.vx -= dx * pull; a.vy -= dy * pull; a.vz -= dz * pull;
          b.vx += dx * pull; b.vy += dy * pull; b.vz += dz * pull;
        }
      }
    }

    // Keep each parent group together as its own sphere, and push spheres apart so their envelopes and links do not overlap.
    interface GroupState {
      members: Array<{ id: string; sim: Sim }>;
      cx: number; cy: number; cz: number; radius: number;
    }
    const byGroup = new Map<string, GroupState>();
    for (const item of live) {
      const key = this.groupOf.get(item.id) ?? '';
      const held = byGroup.get(key);
      if (held) held.members.push(item);
      else byGroup.set(key, { members: [item], cx: 0, cy: 0, cz: 0, radius: 35 });
    }
    const states: GroupState[] = [...byGroup.values()];
    for (const state of states) {
      let cx = 0, cy = 0, cz = 0;
      for (const member of state.members) { cx += member.sim.x; cy += member.sim.y; cz += member.sim.z; }
      const count = state.members.length;
      state.cx = cx / count; state.cy = cy / count; state.cz = cz / count;
      let radius = 35;
      for (const member of state.members) {
        radius = Math.max(radius, Math.hypot(member.sim.x - state.cx, member.sim.y - state.cy, member.sim.z - state.cz));
      }
      state.radius = radius;
    }
    const gap = 2 * ENVELOPE_PAD + (types ? MIN_SPHERE_GAP : MIN_RECORD_SPHERE_GAP);
    for (let i = 0; i < states.length; i++) {
      for (let j = i + 1; j < states.length; j++) {
        const a = states[i], b = states[j];
        let dx = b.cx - a.cx, dy = b.cy - a.cy, dz = b.cz - a.cz;
        let d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d < 0.001) {
          const angle = i * 2.399 + j;
          dx = Math.cos(angle); dy = i % 2 === 0 ? 0.35 : -0.35; dz = Math.sin(angle);
          d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        }
        const want = a.radius + b.radius + gap;
        if (d >= want) continue;
        const force = (want - d) * 0.004 * alpha;
        const ux = dx / d, uy = dy / d, uz = dz / d;
        for (const member of a.members) { member.sim.vx -= ux * force; member.sim.vy -= uy * force; member.sim.vz -= uz * force; }
        for (const member of b.members) { member.sim.vx += ux * force; member.sim.vy += uy * force; member.sim.vz += uz * force; }
      }
    }
    // Keep each sphere's own nodes close to its centre, and the whole picture near the origin.
    for (const state of states) {
      const gx = state.cx * 0.004 * alpha, gy = state.cy * 0.004 * alpha, gz = state.cz * 0.004 * alpha;
      for (const member of state.members) {
        const inner = 0.016 * alpha;
        member.sim.vx -= (member.sim.x - state.cx) * inner + gx;
        member.sim.vy -= (member.sim.y - state.cy) * inner + gy;
        member.sim.vz -= (member.sim.z - state.cz) * inner + gz;
      }
    }

    // Springs only inside one sphere: a link between two spheres is drawn as a curve, but must not
    // pull nodes away from their own centre and stretch the sphere or drag the spheres back together.
    for (const edge of springs) {
      if (this.groupOf.get(edge.parentId) !== this.groupOf.get(edge.childId)) continue;
      const a = this.sims.get(edge.parentId);
      const b = this.sims.get(edge.childId);
      if (!a || !b) continue;
      const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
      const pull = ((d - rest) * 0.022 * alpha) / d;
      a.vx += dx * pull; a.vy += dy * pull; a.vz += dz * pull;
      b.vx -= dx * pull; b.vy -= dy * pull; b.vz -= dz * pull;
    }
    for (const { id, sim } of live) {
      if (this.dragging === id) { sim.vx = sim.vy = sim.vz = 0; continue; }
      sim.vx *= 0.84; sim.vy *= 0.84; sim.vz *= 0.84;
      sim.x += sim.vx; sim.y += sim.vy; sim.z += sim.vz;
    }
    // A hard floor under the gaps: springs between spheres can pull harder than the soft push above,
    // so after moving, shift whole spheres apart until every closest pair keeps its minimum space.
    this.separateSpheres(live, types);
    if (!this.dragging) this.alpha *= 0.986;
  }

  /** Shifts whole spheres apart, without changing their shape, to keep a minimum gap between every pair. */
  private separateSpheres(live: Array<{ id: string; sim: Sim }>, types: boolean) {
    if (live.length < 2) return;
    const gap = types ? MIN_SPHERE_GAP : MIN_RECORD_SPHERE_GAP;
    const byGroup = new Map<string, Array<{ id: string; sim: Sim }>>();
    for (const item of live) {
      const key = this.groupOf.get(item.id) ?? '';
      const list = byGroup.get(key);
      if (list) list.push(item);
      else byGroup.set(key, [item]);
    }
    const groups = [...byGroup.values()];
    if (groups.length < 2) return;
    for (let pass = 0; pass < 8; pass++) {
      const states = groups.map((members) => {
        let cx = 0, cy = 0, cz = 0;
        for (const member of members) { cx += member.sim.x; cy += member.sim.y; cz += member.sim.z; }
        const count = members.length;
        cx /= count; cy /= count; cz /= count;
        let far = 35;
        for (const member of members) far = Math.max(far, Math.hypot(member.sim.x - cx, member.sim.y - cy, member.sim.z - cz));
        return { members, cx, cy, cz, radius: far + ENVELOPE_PAD };
      });
      let moved = false;
      for (let i = 0; i < states.length; i++) {
        for (let j = i + 1; j < states.length; j++) {
          const a = states[i], b = states[j];
          if (this.dragging && (a.members.some((member) => member.id === this.dragging) || b.members.some((member) => member.id === this.dragging))) continue;
          let dx = b.cx - a.cx, dy = b.cy - a.cy, dz = b.cz - a.cz;
          let d = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (d < 0.001) {
            const angle = i * 2.399 + j;
            dx = Math.cos(angle); dy = i % 2 === 0 ? 0.35 : -0.35; dz = Math.sin(angle);
            d = Math.sqrt(dx * dx + dy * dy + dz * dz);
          }
          const want = a.radius + b.radius + gap;
          if (d >= want) continue;
          moved = true;
          const push = (want - d) / 2;
          const ux = dx / d, uy = dy / d, uz = dz / d;
          for (const member of a.members) { member.sim.x -= ux * push; member.sim.y -= uy * push; member.sim.z -= uz * push; }
          for (const member of b.members) { member.sim.x += ux * push; member.sim.y += uy * push; member.sim.z += uz * push; }
          // The centers moved by the shift, so the next pair in this pass sees the new place.
          a.cx -= ux * push; a.cy -= uy * push; a.cz -= uz * push;
          b.cx += ux * push; b.cy += uy * push; b.cz += uz * push;
        }
      }
      // Also keep a minimum gap on screen from the opening camera angle: two spheres can be far apart
      // in 3D yet sit one behind the other, and the one behind would still look crowded. Push them
      // apart in the plane across the opening view direction, without changing their depth.
      for (let i = 0; i < states.length; i++) {
        for (let j = i + 1; j < states.length; j++) {
          const a = states[i], b = states[j];
          if (this.dragging && (a.members.some((member) => member.id === this.dragging) || b.members.some((member) => member.id === this.dragging))) continue;
          const dx = b.cx - a.cx, dy = b.cy - a.cy, dz = b.cz - a.cz;
          const depth = dx * VIEW_DIRECTION.x + dy * VIEW_DIRECTION.y + dz * VIEW_DIRECTION.z;
          let px = dx - depth * VIEW_DIRECTION.x;
          let py = dy - depth * VIEW_DIRECTION.y;
          let pz = dz - depth * VIEW_DIRECTION.z;
          let p = Math.sqrt(px * px + py * py + pz * pz);
          const want = a.radius + b.radius + gap;
          if (p >= want) continue;
          moved = true;
          if (p < 0.001) {
            const angle = i * 2.399 + j;
            px = Math.cos(angle) * VIEW_RIGHT.x + Math.sin(angle) * VIEW_UP.x;
            py = Math.cos(angle) * VIEW_RIGHT.y + Math.sin(angle) * VIEW_UP.y;
            pz = Math.cos(angle) * VIEW_RIGHT.z + Math.sin(angle) * VIEW_UP.z;
            p = Math.sqrt(px * px + py * py + pz * pz);
          }
          const push = (want - p) / 2;
          const ux = px / p, uy = py / p, uz = pz / p;
          for (const member of a.members) { member.sim.x -= ux * push; member.sim.y -= uy * push; member.sim.z -= uz * push; }
          for (const member of b.members) { member.sim.x += ux * push; member.sim.y += uy * push; member.sim.z += uz * push; }
          a.cx -= ux * push; a.cy -= uy * push; a.cz -= uz * push;
          b.cx += ux * push; b.cy += uy * push; b.cz += uz * push;
        }
      }
      if (!moved) break;
    }
  }

  // ---- drawing ---------------------------------------------------------------------------

  private loop = () => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    this.frame++;
    const time = this.clock.getElapsedTime();
    if (this.tween) {
      const tw = this.tween;
      tw.t = Math.min(1, tw.t + 0.045);
      const ease = 1 - Math.pow(1 - tw.t, 3);
      this.controls.target.lerpVectors(tw.fromTarget, tw.toTarget, ease);
      this.camera.position.lerpVectors(tw.fromCam, tw.toCam, ease);
      if (tw.t >= 1) this.tween = null;
    }
    this.controls.update();
    this.step();
    if (this.backdropDirty) this.rebuildBackdrop();
    this.drawNodes(time);
    this.drawEdges(time);
    this.drawEnvelopes();
    this.projectTags();
    if (this.frame % 8 === 0) {
      const offset = this.camera.position.clone().sub(this.controls.target);
      const sph = new THREE.Spherical().setFromVector3(offset);
      this.events.camera({
        azimuth: Math.round(THREE.MathUtils.radToDeg(sph.theta)),
        elevation: Math.round(90 - THREE.MathUtils.radToDeg(sph.phi)),
        distance: Math.round(sph.radius),
      });
    }
    this.renderer.render(this.scene, this.camera);
  };

  private focusSet(): { id: string | null; near: Set<string> } {
    const wanted = this.hovered?.kind === 'node' ? this.hovered.id : this.options.selected?.kind === 'node' ? this.options.selected.id : null;
    // Only something drawn can be the focus: a node a filter has hidden must not dim all the others.
    const focus = wanted && this.view.nodes.some((vn) => vn.node.id === wanted) ? wanted : null;
    const near = new Set<string>();
    if (focus) {
      near.add(focus);
      for (const edge of this.view.edges) {
        if (edge.parentId === focus) near.add(edge.childId);
        if (edge.childId === focus) near.add(edge.parentId);
      }
    }
    return { id: focus, near };
  }

  private drawNodes(time: number) {
    const o = this.options;
    const { id: focus, near } = this.focusSet();
    const live = new Set(this.view.nodes.map((vn) => vn.node.id));
    this.entries.forEach((entry, id) => {
      if (!live.has(id)) {
        this.dropEntry(entry);
        this.entries.delete(id);
      }
    });
    const width = this.renderer.domElement.clientWidth;
    const height = this.renderer.domElement.clientHeight;
    for (const vn of this.view.nodes) {
      const { node } = vn;
      let entry = this.entries.get(node.id);
      if (!entry) {
        const group = new THREE.Group();
        const mesh = new THREE.Mesh(SHAPES[vn.shape], new THREE.MeshStandardMaterial({ color: hex(vn.color), roughness: 0.32, metalness: 0.14 }));
        mesh.userData = { nodeId: node.id };
        const halo = new THREE.Mesh(HALO, new THREE.MeshBasicMaterial({ color: 0x2563eb, transparent: true, opacity: 0.85 }));
        halo.visible = false;
        group.add(mesh, halo);
        const sim = this.target(node);
        group.position.copy(sim);
        this.nodesGroup.add(group);
        const label = document.createElement('div');
        label.className = 'kg-label';
        this.labels.appendChild(label);
        entry = { group, mesh, halo, label, shown: '' };
        this.entries.set(node.id, entry);
      }
      if (entry.mesh.geometry !== SHAPES[vn.shape]) entry.mesh.geometry = SHAPES[vn.shape];
      const target = this.target(node);
      if (this.dragging === node.id) entry.group.position.copy(target);
      else entry.group.position.lerp(target, 0.18);
      entry.mesh.scale.setScalar(vn.radius);
      entry.halo.scale.setScalar(vn.radius);
      entry.halo.lookAt(this.camera.position);
      if (vn.shape !== 0) entry.mesh.rotation.y = time * 0.35 + node.id.charCodeAt(0) * 0.4;

      const selected = o.selected?.kind === 'node' && o.selected.id === node.id;
      const hovered = this.hovered?.kind === 'node' && this.hovered.id === node.id;
      let opacity = 1;
      if (focus) {
        // A chosen record keeps its neighbourhood bright and dims the rest; the search
        // filter does not then fade its neighbours too.
        if (!near.has(node.id)) opacity = 0.18;
      } else if (o.query.trim() && !vn.match) {
        opacity = 0.16;
      } else if (o.diff && !node.isNew) {
        opacity = 0.4;
      }
      const material = entry.mesh.material;
      material.color.setHex(hex(vn.color));
      material.transparent = opacity < 1;
      material.opacity = opacity;
      material.emissive.setHex(selected ? 0x1d4ed8 : hovered ? 0x334155 : 0);
      material.emissiveIntensity = selected ? 0.35 : hovered ? 0.2 : 0;
      const marked = selected || hovered || (o.diff && node.isNew);
      entry.halo.visible = marked;
      if (marked) entry.halo.material.color.setHex(selected ? 0x2563eb : o.diff && node.isNew ? 0x10b981 : 0x475569);

      // The label, placed under the node and left off when the camera is far or the node is behind it.
      const at = entry.group.position.clone();
      at.y -= vn.radius + 3;
      const projected = at.project(this.camera);
      const distance = this.camera.position.distanceTo(entry.group.position);
      const show = o.showLabels && projected.z < 1 && (selected || hovered || (focus !== null && near.has(node.id)) || distance < 2200);
      if (show) {
        const text = node.name;
        if (entry.shown !== text) { entry.label.textContent = text; entry.shown = text; }
        entry.label.style.display = 'block';
        entry.label.style.left = `${(projected.x * 0.5 + 0.5) * width}px`;
        entry.label.style.top = `${(-projected.y * 0.5 + 0.5) * height}px`;
        entry.label.style.opacity = String(Math.min(1, opacity * (distance > 700 ? 0.7 : 1)));
        entry.label.classList.toggle('selected', selected);
        entry.label.classList.toggle('new', o.diff && node.isNew);
      } else {
        entry.label.style.display = 'none';
      }
    }
  }

  private dropEntry(entry: NodeEntry) {
    this.nodesGroup.remove(entry.group);
    entry.mesh.material.dispose();
    entry.halo.material.dispose();
    entry.label.remove();
  }

  private edgeColor(edge: SliceEdge, focus: string | null): { color: THREE.Color; alpha: number } {
    const graph = this.graph!;
    const o = this.options;
    const selected = o.selected?.kind === 'edge' && o.selected.id === edge.id;
    const hovered = this.hovered?.kind === 'edge' && this.hovered.id === edge.id;
    const touches = focus !== null && (edge.parentId === focus || edge.childId === focus);
    let alpha = focus && !touches && !selected && !hovered ? 0.1 : 0.7;
    let color = new THREE.Color(selected ? 0x0f172a : hex(relationshipColor(graph, edge.code)));
    if (o.diff) {
      if (edge.status === 'new') { color = new THREE.Color(0x10b981); alpha = 1; }
      else if (edge.status === 'ended') { color = new THREE.Color(0xf59e0b); alpha = 1; }
      else alpha *= 0.22;
    }
    if (hovered) alpha = 1;
    return { color, alpha };
  }

  private drawEdges(time: number) {
    const geometry = this.edgeLines.geometry;
    const positions = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    const colors = geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (!positions || !colors || !this.graph) return;
    const where = new Map<string, THREE.Vector3>();
    this.entries.forEach((entry, id) => where.set(id, entry.group.position));
    const radius = new Map(this.view.nodes.map((vn) => [vn.node.id, vn.radius]));
    const { id: focus } = this.focusSet();
    this.slots = [];
    const matrix = new THREE.Matrix4();
    const quat = new THREE.Quaternion();
    const one = new THREE.Vector3(1, 1, 1);
    const mid = new THREE.Vector3(), dir = new THREE.Vector3(), perp = new THREE.Vector3(), ctrl = new THREE.Vector3();
    const point = new THREE.Vector3(), tangent = new THREE.Vector3(), look = new THREE.Object3D();
    let slot = 0;
    let arrowCount = 0;
    let forkCount = 0;
    let pulseCount = 0;
    const up = new THREE.Vector3(0, 1, 0);
    // A relationship declared both ways whose other half is also drawn shares one line with it, so
    // the two read as one relationship with arrows at both ends and dots going both ways.
    const drawn = new Map(this.view.edges.map((edge) => [`${edge.code}|${edge.parentId}|${edge.childId}`, edge.id]));
    const laneOf = new Map<string, string>();
    for (const edge of this.view.edges) {
      const shape = linkShape(this.shapes, edge.code);
      const partner = shape.inverse ? drawn.get(`${shape.inverse}|${edge.childId}|${edge.parentId}`) : undefined;
      laneOf.set(edge.id, partner && partner < edge.id ? partner : edge.id);
    }
    // Relationship types between the same two entity types fan out, so each can be seen and picked.
    const pairKey = (edge: SliceEdge) => (edge.parentId < edge.childId ? `${edge.parentId}|${edge.childId}` : `${edge.childId}|${edge.parentId}`);
    const between = new Map<string, string[]>();
    for (const edge of this.view.edges) {
      const lanes = between.get(pairKey(edge)) ?? [];
      const lane = laneOf.get(edge.id)!;
      if (!lanes.includes(lane)) lanes.push(lane);
      between.set(pairKey(edge), lanes);
    }
    let a = new THREE.Vector3(), b = new THREE.Vector3();
    const curveAt = (t: number, out: THREE.Vector3) => {
      const k = 1 - t;
      return out.set(
        k * k * a.x + 2 * k * t * ctrl.x + t * t * b.x,
        k * k * a.y + 2 * k * t * ctrl.y + t * t * b.y,
        k * k * a.z + 2 * k * t * ctrl.z + t * t * b.z,
      );
    };
    const tangentAt = (t: number, out: THREE.Vector3) => {
      const k = 1 - t;
      return out.set(
        2 * k * (ctrl.x - a.x) + 2 * t * (b.x - ctrl.x),
        2 * k * (ctrl.y - a.y) + 2 * t * (b.y - ctrl.y),
        2 * k * (ctrl.z - a.z) + 2 * t * (b.z - ctrl.z),
      ).normalize();
    };
    /** Puts a mark on the line at t, its +z pointing along the line (forward) or back toward the parent. */
    const side = new THREE.Vector3(), lift = new THREE.Vector3(), toCamera = new THREE.Vector3();
    const place = (mesh: THREE.InstancedMesh, index: number, t: number, forward: boolean, colour: THREE.Color) => {
      curveAt(t, point);
      tangentAt(t, tangent);
      if (!forward) tangent.negate();
      if (mesh === this.forks) {
        // Turn the split to face the camera: its prongs spread across the screen, not toward you.
        side.crossVectors(tangent, toCamera.subVectors(this.camera.position, point));
        if (side.lengthSq() < 1e-6) side.set(1, 0, 0).cross(tangent);
        side.normalize();
        lift.crossVectors(tangent, side);
        matrix.makeBasis(side, lift, tangent).setPosition(point);
      } else {
        look.position.copy(point);
        look.lookAt(point.clone().add(tangent));
        matrix.compose(point, look.quaternion, one);
      }
      mesh.setMatrixAt(index, matrix);
      mesh.setColorAt(index, colour);
    };
    for (const edge of this.view.edges) {
      const from = where.get(edge.parentId);
      const to = where.get(edge.childId);
      if (!from || !to || slot >= this.edgeCapacity) continue;
      a = from;
      b = to;
      const shape = linkShape(this.shapes, edge.code);
      const { color, alpha } = this.edgeColor(edge, focus);
      const blended = color.clone().lerp(BACKGROUND, 1 - alpha);
      mid.addVectors(a, b).multiplyScalar(0.5);
      // Bend each line the same way whichever end it starts from, so two halves of one relationship meet.
      const forwards = edge.parentId < edge.childId;
      dir.subVectors(forwards ? b : a, forwards ? a : b);
      const dist = dir.length() || 1;
      perp.crossVectors(dir, up);
      if (perp.lengthSq() < 0.001) perp.set(1, 0, 0);
      perp.normalize();
      const lane = laneOf.get(edge.id) ?? edge.id;
      const group = between.get(pairKey(edge)) ?? [lane];
      if (edge.parentId === edge.childId) {
        // A type related to itself: out to the side and back.
        ctrl.copy(mid).add(new THREE.Vector3(46 + group.indexOf(lane) * 16, 46 + group.indexOf(lane) * 16, 0));
      } else if (group.length > 1) {
        ctrl.copy(mid).addScaledVector(perp, (group.indexOf(lane) - (group.length - 1) / 2) * 34);
      } else {
        ctrl.copy(mid).addScaledVector(perp, (lane.charCodeAt(lane.length - 1) % 2 === 0 ? 1 : -1) * Math.min(22, dist * 0.12));
      }
      const base = slot * SEGMENTS * 2 * 3;
      const prev = new THREE.Vector3().copy(a);
      for (let s = 1; s <= SEGMENTS; s++) {
        curveAt(s / SEGMENTS, point);
        const at = base + (s - 1) * 6;
        positions.setXYZ(at / 3, prev.x, prev.y, prev.z);
        positions.setXYZ(at / 3 + 1, point.x, point.y, point.z);
        colors.setXYZ(at / 3, blended.r, blended.g, blended.b);
        colors.setXYZ(at / 3 + 1, blended.r, blended.g, blended.b);
        prev.copy(point);
      }
      this.slots.push({ edge, a: a.clone(), b: b.clone() });

      // The ends. A many end splits into a fork that meets the node; a one end the line runs into gets
      // an arrowhead just short of the node: the child always, the parent too when it is two-way.
      const parentRadius = radius.get(edge.parentId) ?? 10;
      const childRadius = radius.get(edge.childId) ?? 10;
      if (shape.child === 'many') {
        place(this.forks, forkCount++, Math.max(0.55, Math.min(0.97, 1 - (childRadius + 1) / dist)), true, blended);
      } else {
        place(this.arrows, arrowCount++, Math.max(0.55, Math.min(0.95, 1 - (childRadius + 3) / dist)), true, blended);
      }
      if (shape.parent === 'many') {
        place(this.forks, forkCount++, Math.min(0.45, Math.max(0.03, (parentRadius + 1) / dist)), false, blended);
      } else if (shape.twoWay) {
        place(this.arrows, arrowCount++, Math.min(0.45, Math.max(0.05, (parentRadius + 3) / dist)), false, blended);
      }

      // When both halves of a two-way relationship are drawn, the first carries the dots for both.
      if (this.options.showPulses && alpha > 0.25 && edge.status !== 'ended' && lane === edge.id) {
        // Dots run from parent to child; on a two-way line a second set runs back, half a lap apart.
        const t = (time * 0.25 + slot * 0.17) % 1;
        matrix.compose(curveAt(t, point), quat.identity(), one);
        this.pulses.setMatrixAt(pulseCount, matrix);
        this.pulses.setColorAt(pulseCount, color);
        pulseCount++;
        if (shape.twoWay) {
          matrix.compose(curveAt(1 - ((t + 0.5) % 1), point), quat.identity(), one);
          this.pulses.setMatrixAt(pulseCount, matrix);
          this.pulses.setColorAt(pulseCount, color);
          pulseCount++;
        }
      }
      slot++;
    }
    geometry.setDrawRange(0, slot * SEGMENTS * 2);
    positions.needsUpdate = true;
    colors.needsUpdate = true;
    this.arrows.count = arrowCount;
    this.forks.count = forkCount;
    this.pulses.count = pulseCount;
    for (const mesh of [this.arrows, this.forks, this.pulses]) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  private clearEnvelopeTags() {
    for (const tag of this.envelopeTags.values()) tag.el.remove();
    this.envelopeTags.clear();
  }

  /** One translucent sphere around each parent group (or category remainder), following them as they move. */
  private drawEnvelopes() {
    const show = this.options.mode === 'network';
    this.envelopes.visible = show;
    if (!show || !this.graph || !this.clusters) {
      this.clearEnvelopeTags();
      return;
    }
    const showLabels = this.options.showGroupLabels;
    if (!showLabels) this.clearEnvelopeTags();
    const byGroup = new Map<string, THREE.Vector3[]>();
    this.entries.forEach((entry, id) => {
      const group = this.groupOf.get(id);
      if (!group) return;
      const list = byGroup.get(group) ?? [];
      list.push(entry.group.position);
      byGroup.set(group, list);
    });
    const seen = new Set<string>();
    byGroup.forEach((points, group) => {
      if (points.length < 2) return;
      const cluster = this.clusters!.byKey.get(group);
      if (!cluster) return;
      seen.add(group);
      const centre = new THREE.Vector3();
      points.forEach((p) => centre.add(p));
      centre.divideScalar(points.length);
      let far = 35;
      points.forEach((p) => { far = Math.max(far, p.distanceTo(centre)); });
      const colour = hex(cluster.color);
      let held = this.envelope.get(group);
      if (!held) {
        const fill = new THREE.Mesh(UNIT_SPHERE, new THREE.MeshPhysicalMaterial({ color: colour, transparent: true, opacity: 0.055, roughness: 0.4, side: THREE.BackSide, depthWrite: false }));
        const wire = new THREE.LineSegments(UNIT_WIRE, new THREE.LineBasicMaterial({ color: colour, transparent: true, opacity: 0.16 }));
        this.envelopes.add(fill, wire);
        held = { fill, wire };
        this.envelope.set(group, held);
      }
      (held.fill.material as THREE.MeshPhysicalMaterial).color.setHex(colour);
      (held.wire.material as THREE.LineBasicMaterial).color.setHex(colour);
      held.fill.visible = held.wire.visible = true;
      held.fill.position.copy(centre);
      held.wire.position.copy(centre);
      const radius = far + ENVELOPE_PAD;
      held.fill.scale.setScalar(radius);
      held.wire.scale.setScalar(radius);
      if (showLabels) {
        // A label at the top of the sphere names the parent group (or category remainder) and its count.
        const types = this.graph!.level === 'types';
        const many = points.length === 1 ? (types ? 'type' : 'record') : (types ? 'types' : 'records');
        const title = cluster.label;
        const sub = cluster.parentDomainCode ? `${cluster.groupName} · ${points.length} ${many}` : `${points.length} ${many}`;
        let tag = this.envelopeTags.get(group);
        if (!tag) {
          const el = document.createElement('div');
          el.className = 'kg-tag';
          const titleEl = document.createElement('b');
          const subEl = document.createElement('span');
          el.append(titleEl, subEl);
          this.labels.appendChild(el);
          tag = { el, at: new THREE.Vector3(), title: '', sub: '' };
          this.envelopeTags.set(group, tag);
        }
        const titleEl = tag.el.firstElementChild as HTMLElement;
        const subEl = tag.el.lastElementChild as HTMLElement;
        titleEl.style.color = cluster.color;
        if (tag.title !== title) { titleEl.textContent = title; tag.title = title; }
        if (tag.sub !== sub) { subEl.textContent = sub; tag.sub = sub; }
        tag.at.set(centre.x, centre.y + radius, centre.z);
      }
    });
    this.envelope.forEach((held, group) => {
      if (!seen.has(group)) held.fill.visible = held.wire.visible = false;
    });
    for (const [group, tag] of this.envelopeTags) {
      if (!seen.has(group)) { tag.el.remove(); this.envelopeTags.delete(group); }
    }
  }

  private tag(text: string, sub: string, color: string, at: THREE.Vector3) {
    const el = document.createElement('div');
    el.className = 'kg-tag';
    const title = document.createElement('b');
    title.style.color = color;
    title.textContent = text;
    const small = document.createElement('span');
    small.textContent = sub;
    el.append(title, small);
    this.labels.appendChild(el);
    this.tags.push({ el, at });
  }

  private clearBackdrop() {
    while (this.backdrop.children.length) {
      const child = this.backdrop.children[0] as THREE.Mesh;
      this.backdrop.remove(child);
      child.geometry?.dispose();
      const material = child.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(material)) material.forEach((m) => m.dispose());
      else material?.dispose();
    }
    this.tags.forEach((tag) => tag.el.remove());
    this.tags = [];
    this.clearEnvelopeTags();
  }

  /** Planes, pillars and labels for the strata and timeline projections. Rebuilt when they change, not every frame. */
  private rebuildBackdrop() {
    this.backdropDirty = false;
    this.clearBackdrop();
    const graph = this.graph;
    if (!graph) return;
    const o = this.options;
    const size = 560;
    const plane = (y: number, color: string, opacity: number) => {
      const geo = new THREE.PlaneGeometry(size, size);
      geo.rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(geo, new THREE.MeshPhysicalMaterial({ color: hex(color), transparent: true, opacity, roughness: 0.25, side: THREE.DoubleSide, depthWrite: false }));
      mesh.position.y = y;
      this.backdrop.add(mesh);
      const border = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(size, 0.5, size)), new THREE.LineBasicMaterial({ color: hex(color), transparent: true, opacity: 0.45 }));
      border.position.y = y;
      this.backdrop.add(border);
    };

    if (o.mode === 'strata') {
      const mid = (this.planes.length - 1) / 2;
      this.planes.forEach((item, index) => {
        const y = (mid - index) * o.layerGap;
        plane(y, item.color, 0.07);
        this.tag(item.label, item.sub, item.color, new THREE.Vector3(-size / 2 + 12, y + 12, size / 2 - 12));
      });
      // A pillar for every record that more than one source supplied, with a ghost on each other plane.
      const pillars: number[] = [];
      const ghostMaterial = new THREE.MeshBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.55 });
      for (const vn of this.view.nodes) {
        const sim = this.sims.get(vn.node.id);
        if (!sim) continue;
        const own = this.planeOf(vn.node);
        const on = vn.node.sources.map((use) => this.planes.findIndex((p) => p.key === use.sourceCode)).filter((at) => at >= 0 && at !== own);
        if (!on.length) continue;
        const all = [own, ...on];
        const top = (mid - Math.min(...all)) * o.layerGap;
        const bottom = (mid - Math.max(...all)) * o.layerGap;
        pillars.push(sim.x * 0.9, top, sim.z * 0.9, sim.x * 0.9, bottom, sim.z * 0.9);
        for (const at of on) {
          const ghost = new THREE.Mesh(GHOST, ghostMaterial);
          ghost.position.set(sim.x * 0.9, (mid - at) * o.layerGap, sim.z * 0.9);
          this.backdrop.add(ghost);
        }
      }
      if (pillars.length) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pillars, 3));
        const lines = new THREE.LineSegments(geo, new THREE.LineDashedMaterial({ color: 0x94a3b8, dashSize: 6, gapSize: 5, transparent: true, opacity: 0.55 }));
        lines.computeLineDistances();
        this.backdrop.add(lines);
      }
    } else if (o.mode === 'timeline') {
      o.points.forEach((date, index) => {
        const y = this.timeY(date);
        const last = index === o.points.length - 1;
        plane(y, '#64748b', 0.025);
        const sub = last ? 'the date you set at the top' : index === 0 ? 'records whose first link is older sit here' : 'a stop on the slider';
        this.tag(last ? `As Of ${longDate(date)}` : pointLabel(date, false), sub, '#475569', new THREE.Vector3(size / 2 - 12, y + 10, size / 2 - 12));
      });
      const y = this.timeY(o.at);
      plane(y, '#2563eb', 0.1);
      this.tag(longDate(o.at), 'the slider date: links below it have begun', '#2563eb', new THREE.Vector3(-size / 2 + 12, y + 14, size / 2 - 12));
    }
  }

  private projectTags() {
    const width = this.renderer.domElement.clientWidth;
    const height = this.renderer.domElement.clientHeight;
    for (const tag of [...this.tags, ...this.envelopeTags.values()]) {
      const projected = tag.at.clone().project(this.camera);
      if (projected.z > 1) {
        tag.el.style.display = 'none';
      } else {
        tag.el.style.display = 'block';
        tag.el.style.left = `${(projected.x * 0.5 + 0.5) * width}px`;
        tag.el.style.top = `${(-projected.y * 0.5 + 0.5) * height}px`;
      }
    }
  }

  // ---- camera ----------------------------------------------------------------------------

  private flyTo(target: THREE.Vector3, camera: THREE.Vector3) {
    this.tween = { fromTarget: this.controls.target.clone(), toTarget: target.clone(), fromCam: this.camera.position.clone(), toCam: camera.clone(), t: 0 };
  }

  /** The centre and radius of the nodes drawn, so the camera frames what is shown, not hidden scopes. */
  private graphBounds(): { centre: THREE.Vector3; radius: number } {
    const centre = new THREE.Vector3();
    const visible = this.view.nodes.length
      ? this.view.nodes.map((vn) => ({ point: this.target(vn.node), radius: vn.radius }))
      : (this.graph?.nodes ?? []).map((node) => ({ point: this.target(node), radius: 0 }));
    const points = visible.map((item) => item.point);
    for (const p of points) centre.add(p);
    if (points.length) centre.divideScalar(points.length);
    let radius = 60;
    for (const item of visible) radius = Math.max(radius, item.point.distanceTo(centre) + item.radius);
    return { centre, radius };
  }

  frameAll() {
    const { centre, radius } = this.graphBounds();
    const dir = VIEW_DIRECTION.clone();
    const distance = Math.min(6500, Math.max(360, radius * 2.8));
    this.flyTo(centre, centre.clone().addScaledVector(dir, distance));
  }

  preset(name: 'iso' | 'top' | 'front' | 'side') {
    const { centre, radius } = this.graphBounds();
    const distance = Math.min(6500, Math.max(360, radius * 2.4));
    if (name === 'iso') this.frameAll();
    else if (name === 'top') this.flyTo(centre, new THREE.Vector3(centre.x, centre.y + distance, centre.z));
    else if (name === 'front') this.flyTo(centre, new THREE.Vector3(centre.x, centre.y, centre.z + distance));
    else this.flyTo(centre, new THREE.Vector3(centre.x + distance, centre.y, centre.z));
  }

  dolly(factor: number) {
    const offset = this.camera.position.clone().sub(this.controls.target).multiplyScalar(factor);
    this.flyTo(this.controls.target, this.controls.target.clone().add(offset));
  }

  flyToNode(id: string) {
    const node = this.graph?.nodes.find((item) => item.id === id);
    const entry = this.entries.get(id);
    if (!node) return;
    const at = entry ? entry.group.position.clone() : this.target(node);
    // Approach from a fixed, upright angle rather than the camera's current one, which the
    // auto-rotate may have tipped: the node lands centred with its neighbours around it.
    const dir = VIEW_DIRECTION.clone();
    // Step back with how many relationships are drawn on the node: a hub opens wider than a leaf.
    const links = this.view.nodes.find((vn) => vn.node.id === id)?.links ?? 0;
    const distance = Math.min(1200, Math.max(420, 420 + links * 16));
    this.flyTo(at, at.clone().addScaledVector(dir, distance));
  }

  /** Spreads the records out again and lets the layout settle. */
  relayout() {
    if (!this.graph) return;
    this.setGraph(this.graph);
  }

  // ---- picking ---------------------------------------------------------------------------

  private ndc(event: PointerEvent | MouseEvent) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
  }

  private pick(event: PointerEvent | MouseEvent): GraphPick | null {
    this.raycaster.setFromCamera(this.ndc(event), this.camera);
    const meshes = [...this.entries.values()].map((entry) => entry.mesh);
    const hit = this.raycaster.intersectObjects(meshes, false)[0];
    if (hit) return { kind: 'node', id: String(hit.object.userData.nodeId) };
    if (!this.slots.length) return null;
    this.edgeLines.geometry.computeBoundingSphere();
    const line = this.raycaster.intersectObject(this.edgeLines, false)[0];
    if (line && line.index !== undefined && line.index !== null) {
      const slot = Math.floor(line.index / 2 / SEGMENTS);
      const found = this.slots[slot];
      if (found) return { kind: 'edge', id: found.edge.id };
    }
    return null;
  }

  private onDown = (event: PointerEvent) => {
    this.down = { x: event.clientX, y: event.clientY, button: event.button };
    this.moved = false;
    if (event.button !== 0) return;
    const hit = this.pick(event);
    if (hit?.kind === 'node') {
      this.dragging = hit.id;
      this.controls.enabled = false;
      const entry = this.entries.get(hit.id);
      const direction = new THREE.Vector3();
      this.camera.getWorldDirection(direction);
      if (entry) this.dragPlane.setFromNormalAndCoplanarPoint(direction.negate(), entry.group.position);
      this.renderer.domElement.style.cursor = 'grabbing';
    }
  };

  private onDrag = (event: PointerEvent) => {
    if (Math.hypot(event.clientX - this.down.x, event.clientY - this.down.y) > 4) this.moved = true;
    if (!this.dragging) return;
    this.raycaster.setFromCamera(this.ndc(event), this.camera);
    const at = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.dragPlane, at)) return;
    const sim = this.sims.get(this.dragging);
    if (!sim) return;
    if (this.options.mode === 'network') {
      sim.x = at.x; sim.y = at.y; sim.z = at.z;
      this.alpha = Math.max(this.alpha, 0.3);
    } else {
      sim.x = at.x / (this.options.mode === 'strata' ? 0.9 : 0.85);
      sim.z = at.z / (this.options.mode === 'strata' ? 0.9 : 0.85);
      this.backdropDirty = true;
    }
    this.events.hover(null);
  };

  private onMove = (event: PointerEvent) => {
    if (this.dragging) return;
    const hit = this.pick(event);
    const rect = this.container.getBoundingClientRect();
    this.hovered = hit;
    this.renderer.domElement.style.cursor = hit ? 'pointer' : 'grab';
    this.events.hover(hit ? { ...hit, x: event.clientX - rect.left, y: event.clientY - rect.top } : null);
  };

  private onLeave = () => {
    if (this.dragging) return;
    this.hovered = null;
    this.events.hover(null);
  };

  private onUp = (event: PointerEvent) => {
    if (this.dragging) {
      this.dragging = null;
      this.controls.enabled = true;
      this.renderer.domElement.style.cursor = 'grab';
      this.backdropDirty = true;
    }
    // Only a click on the canvas itself picks: a click on a button over it does not clear the selection.
    if (this.moved || event.button !== 0 || event.target !== this.renderer.domElement) return;
    this.events.select(this.hovered ?? this.pick(event));
  };

  private onContext = (event: MouseEvent) => {
    event.preventDefault();
    if (Math.hypot(event.clientX - this.down.x, event.clientY - this.down.y) > 4) return;
    const hit = this.pick(event);
    if (hit) this.events.context(hit, event.clientX, event.clientY);
  };

  // ---- size and clean-up -------------------------------------------------------------------

  private fit() {
    const rect = this.container.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    this.camera.aspect = rect.width / rect.height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(rect.width, rect.height);
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resize.disconnect();
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('pointerdown', this.onDown);
    canvas.removeEventListener('pointermove', this.onMove);
    canvas.removeEventListener('contextmenu', this.onContext);
    canvas.removeEventListener('pointerleave', this.onLeave);
    window.removeEventListener('pointerup', this.onUp);
    window.removeEventListener('pointermove', this.onDrag);
    this.controls.dispose();
    this.entries.forEach((entry) => this.dropEntry(entry));
    this.entries.clear();
    this.clearBackdrop();
    this.envelope.forEach((held) => {
      (held.fill.material as THREE.Material).dispose();
      (held.wire.material as THREE.Material).dispose();
    });
    this.edgeLines.geometry.dispose();
    this.edgeLines.material.dispose();
    this.arrows.dispose();
    this.pulses.dispose();
    this.forks.dispose();
    this.renderer.dispose();
    canvas.remove();
  }
}
