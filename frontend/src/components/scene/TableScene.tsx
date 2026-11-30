import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import "./TableScene.css";
import { HAIR, SKIN } from "./palette";

export interface TablePlayer {
  uid: string;
  nickname: string;
  /** Their number at the table, the same as their card's. */
  order?: number;
  color?: string;
  /** Public role name, once roles are public. */
  tag?: string;
  status?: { label: string; tone: "done" | "waiting" | "alert" };
}

interface TableSceneProps {
  players: TablePlayer[];
  /** The viewer's own seat (a student). The teacher has no seat and watches the whole table. */
  selfUid?: string;
  focusPlayerUid?: string;
  activePlayer?: string;
  onPlayerSelect?: (uid: string) => void;
  phase?: string;
  cameraMode?: "mission" | "table" | "review";
  reducedMotion?: boolean;
  quality?: "high" | "low";
  /** Title-screen mode: no name plates or controls; the camera slowly looks around the table. */
  attract?: boolean;
  /** The person my own right hand points at (voting). */
  pointAt?: string;
  /** The classroom screen: the whole table from above, nobody's seat. */
  overview?: boolean;
  /** The AI moderator takes the seat across the table (in overview, the far side); everyone else sits around it. */
  host?: TableHost;
}

/** The AI moderator in the middle seat across the table: a clock with a speech bubble. */
export interface TableHost {
  bubble: string;
  /** The bubble is question time's standing offer (tap me for more time), not an announcement. */
  hint: boolean;
  /** Tapping the clock adds time now (a student, in question time). */
  clickable: boolean;
  speaking: boolean;
  voice: boolean;
  voiceOn: boolean;
  onClick: () => void;
  toggleVoice: () => void;
}

type LoungePlayer = TablePlayer;
const HOST_ID = "__ai_host__";

const LEVEL_PITCH = -0.1;

type Avatar = {
  uid: string;
  root: THREE.Group;
  head: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  halo: THREE.Mesh;
  label: THREE.Vector3;
  index: number;
};

const DEMO_PLAYERS: LoungePlayer[] = [
  { uid: "demo-1", nickname: "루카", color: "#a56b53" },
  { uid: "demo-2", nickname: "올리브", color: "#7e987c" },
  { uid: "demo-3", nickname: "모카", color: "#b88f6e" },
  { uid: "demo-4", nickname: "니나", color: "#667f9c" },
  { uid: "demo-5", nickname: "초록", color: "#a78297" },
];

const COATS = ["#a56b53", "#7e987c", "#b88f6e", "#667f9c", "#a78297"];

/**
 * Everyone sits the same distance apart around the round table. In first person the viewer's own
 * chair is one of the places (at the near edge, angle π); left to right from the viewer's left.
 */
function seatAngles(count: number, viewerSeat: boolean, hostSeat = false) {
  const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));
  if (hostSeat && !viewerSeat) return Array.from({ length: count }, (_, index) => wrap(((index + 1) * Math.PI * 2) / (count + 1)));
  if (hostSeat) {
    // The moderator straight across (angle 0): half the table on my left, half on my right.
    const left = Math.ceil(count / 2);
    const right = count - left;
    return Array.from({ length: count }, (_, index) =>
      wrap(index < left ? Math.PI + ((index + 1) * Math.PI) / (left + 1) : ((index - left + 1) * Math.PI) / (right + 1)),
    );
  }
  const total = count + (viewerSeat ? 1 : 0);
  return Array.from({ length: count }, (_, index) => {
    const angle = (viewerSeat ? Math.PI : -Math.PI / 2) + ((index + 1) * Math.PI * 2) / total;
    return Math.atan2(Math.sin(angle), Math.cos(angle));
  });
}

/** Everyone sits evenly around the table facing its middle; the viewer is in one of the seats (or above it all, in overview). Up to eight people. */
export default function TableScene({
  players,
  selfUid,
  activePlayer,
  focusPlayerUid,
  onPlayerSelect,
  phase,
  cameraMode = "table",
  reducedMotion = false,
  quality = "high",
  attract = false,
  pointAt,
  overview = false,
  host,
}: TableSceneProps) {
  const withHost = Boolean(host) && !attract;
  const hostPropsRef = useRef(host);
  hostPropsRef.current = host;
  const bubbleRef = useRef<HTMLDivElement>(null);
  // No own seat or arms: the title screen and the classroom overview.
  const noSeat = attract || overview;
  const pointRef = useRef(pointAt);
  pointRef.current = pointAt;
  const attractRef = useRef(attract);
  attractRef.current = attract;
  const hostRef = useRef<HTMLDivElement>(null);
  const labelRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const selectRef = useRef(onPlayerSelect);
  const focusRef = useRef(focusPlayerUid ?? activePlayer);
  const phaseRef = useRef(phase);
  const cameraModeRef = useRef(cameraMode);
  cameraModeRef.current = cameraMode;
  const resetRef = useRef<() => void>(() => {});
  const [failed, setFailed] = useState(false);
  const [hovered, setHovered] = useState<string | null>(null);
  const people = (players?.length ? players : DEMO_PLAYERS)
    .filter((person) => person.uid !== selfUid)
    .slice(0, 8);
  // Larger tables seat everyone a little smaller and farther out so chairs do not overlap.
  const seated = people.length + (withHost ? 1 : 0);
  const seatScale = seated >= 7 ? 0.8 : seated === 6 ? 0.88 : 1;
  const seatRadius = 2.3;
  // My eyes are as high as everyone else's (their eyes sit at 2.116 before the seat scale),
  // looking only slightly down so the table stays in view.
  const eyeHeight = 2.116 * seatScale;
  const peopleKey = people
    .map((person) => `${person.uid}:${person.nickname}:${person.color ?? ""}`)
    .join("|");
  const selfColor = players?.find((person) => person.uid === selfUid)?.color;
  selectRef.current = onPlayerSelect;
  focusRef.current = focusPlayerUid ?? activePlayer;
  phaseRef.current = phase;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: quality === "high",
        alpha: false,
        powerPreference: "high-performance",
      });
    } catch {
      setFailed(true);
      return;
    }

    setFailed(false);
    // Machines without a GPU render WebGL in software; keep the table light there.
    const gl = renderer.getContext();
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const software = /swiftshader|llvmpipe|software|basic render/i.test(String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : ""));
    const rich = quality === "high" && !software;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, rich ? 1.7 : 1));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.52;
    renderer.shadowMap.enabled = rich;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.className = "immersive-scene__canvas";
    renderer.domElement.setAttribute("aria-hidden", "true");
    host.prepend(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#111c25");
    scene.fog = new THREE.Fog("#111c25", 10, 25);
    const world = new THREE.Group();
    scene.add(world);
    const camera = new THREE.PerspectiveCamera(64, 1, 0.065, 45);
    const ownedGeometries = new Set<THREE.BufferGeometry>();
    const ownedMaterials = new Set<THREE.Material>();
    const ownedTextures = new Set<THREE.Texture>();
    const shapeCache = new Map<string, THREE.BufferGeometry>();
    const materialCache = new Map<string, THREE.MeshStandardMaterial>();
    const selectable: THREE.Object3D[] = [];
    const avatars: Avatar[] = [];

    const material = (
      color: string,
      roughness = 0.72,
      metalness = 0,
      emissive = "#000000",
      emissiveIntensity = 0,
    ) => {
      const key = `${color}:${roughness}:${metalness}:${emissive}:${emissiveIntensity}`;
      const cached = materialCache.get(key);
      if (cached) return cached;
      const result = new THREE.MeshStandardMaterial({
        color,
        roughness,
        metalness,
        emissive,
        emissiveIntensity,
      });
      materialCache.set(key, result);
      ownedMaterials.add(result);
      return result;
    };
    const geometry = (key: string, make: () => THREE.BufferGeometry) => {
      const cached = shapeCache.get(key);
      if (cached) return cached;
      const created = make();
      shapeCache.set(key, created);
      ownedGeometries.add(created);
      return created;
    };
    const add = (
      parent: THREE.Object3D,
      shape: THREE.BufferGeometry,
      surface: THREE.Material,
      x = 0,
      y = 0,
      z = 0,
    ) => {
      const part = new THREE.Mesh(shape, surface);
      part.position.set(x, y, z);
      part.castShadow = true;
      part.receiveShadow = true;
      parent.add(part);
      return part;
    };
    const box = (
      parent: THREE.Object3D,
      w: number,
      h: number,
      d: number,
      surface: THREE.Material,
      x = 0,
      y = 0,
      z = 0,
      radius = 0.025,
    ) =>
      add(
        parent,
        geometry(`b:${w}:${h}:${d}:${radius}`, () =>
          new RoundedBoxGeometry(
            w,
            h,
            d,
            2,
            Math.min(radius, w / 4, h / 4, d / 4),
          ),
        ),
        surface,
        x,
        y,
        z,
      );
    const cylinder = (
      parent: THREE.Object3D,
      top: number,
      bottom: number,
      h: number,
      surface: THREE.Material,
      x = 0,
      y = 0,
      z = 0,
      segments = 32,
    ) =>
      add(
        parent,
        geometry(`c:${top}:${bottom}:${h}:${segments}`, () =>
          new THREE.CylinderGeometry(top, bottom, h, segments),
        ),
        surface,
        x,
        y,
        z,
      );
    const sphere = (
      parent: THREE.Object3D,
      radius: number,
      surface: THREE.Material,
      x = 0,
      y = 0,
      z = 0,
      width = 12,
      height = 8,
    ) =>
      add(
        parent,
        geometry(`s:${radius}:${width}:${height}`, () =>
          new THREE.SphereGeometry(radius, width, height),
        ),
        surface,
        x,
        y,
        z,
      );
    const ring = (
      parent: THREE.Object3D,
      radius: number,
      tube: number,
      surface: THREE.Material,
      x: number,
      y: number,
      z: number,
      horizontal = true,
    ) => {
      const result = add(
        parent,
        geometry(`r:${radius}:${tube}`, () =>
          new THREE.TorusGeometry(radius, tube, 8, 64),
        ),
        surface,
        x,
        y,
        z,
      );
      if (horizontal) result.rotation.x = Math.PI / 2;
      return result;
    };

    const darkWood = material("#382a25");
    const brightWood = material("#956342");
    const brass = material("#c69b5e", 0.34, 0.68);
    const mutedBrass = material("#8e744f", 0.48, 0.48);
    const felt = material("#3e7464", 0.97);
    const feltDeep = material("#294c43", 0.96);
    const cream = material("#e7d7b7", 0.86);
    const ink = material("#242625", 0.85);
    const wall = material("#28342f", 0.95);
    const wallPanel = material("#344238", 0.92);
    const red = material("#984e46", 0.78);
    const glass = material("#d9aa72", 0.1, 0.2);

    scene.add(new THREE.HemisphereLight("#b9d4e0", "#4b3327", 2.25));
    const key = new THREE.DirectionalLight("#ffd4a0", 3.0);
    key.position.set(1.3, 5.2, 2.8);
    key.castShadow = rich;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -5.5;
    key.shadow.camera.right = 5.5;
    key.shadow.camera.top = 5.5;
    key.shadow.camera.bottom = -5.5;
    key.shadow.normalBias = 0.045;
    key.shadow.radius = 3;
    scene.add(key);
    const cool = new THREE.DirectionalLight("#89b7d0", 1.4);
    cool.position.set(-3, 3, -3.4);
    scene.add(cool);
    const lampLight = new THREE.PointLight("#ffbf78", 18, 7, 1.8);
    lampLight.position.set(0, 3.28, 0);
    scene.add(lampLight);

    // Complete room walls prevent the camera from ever looking beyond a model set.
    box(world, 11, 0.12, 11, darkWood, 0, -0.095, -0.35, 0.02);
    const floorboards = ["#674a36", "#76523b", "#825b40", "#6e4f3b"].map((c) =>
      material(c),
    );
    for (let i = 0; i < 14; i += 1)
      for (let j = 0; j < 11; j += 1) {
        box(
          world,
          0.75,
          0.025,
          0.96,
          floorboards[(i + j * 3) % floorboards.length],
          -4.88 + i * 0.75,
          -0.018,
          -5.12 + j * 0.96 + (i % 2) * 0.18,
          0.002,
        );
      }
    cylinder(world, 3.17, 3.17, 0.017, feltDeep, 0, 0.02, 0, 12);
    ring(world, 3.0, 0.025, mutedBrass, 0, 0.032, 0);

    box(world, 11, 5.4, 0.22, wall, 0, 2.64, -4.61);
    box(world, 0.22, 5.4, 11, wall, -5.42, 2.64, -0.35);
    box(world, 0.22, 5.4, 11, wall, 5.42, 2.64, -0.35);
    box(world, 11, 0.14, 0.35, darkWood, 0, 1.11, -4.45);
    box(world, 11, 0.1, 0.35, brass, 0, 1.2, -4.46);
    box(world, 11, 0.22, 0.38, darkWood, 0, 4.52, -4.45);
    for (let i = 0; i < 8; i += 1) {
      box(world, 1.18, 1.08, 0.035, wallPanel, -4.55 + i * 1.3, 0.56, -4.485, 0.015);
      box(world, 0.055, 1.19, 0.09, brightWood, -5.2 + i * 1.3, 0.59, -4.38, 0.008);
    }

    const night = material("#172c3a", 0.2, 0.1, "#285773", 0.15);
    const makeWindow = (x: number) => {
      const frame = new THREE.Group();
      frame.position.set(x, 2.91, -4.43);
      world.add(frame);
      box(frame, 1.72, 2.34, 0.12, darkWood);
      box(frame, 1.54, 2.16, 0.035, night, 0, 0, 0.073);
      for (let i = 0; i < 6; i += 1) {
        const height = 0.35 + ((i * 13) % 5) * 0.19;
        box(
          frame,
          0.23,
          height,
          0.012,
          material(i % 2 ? "#233d4b" : "#294753"),
          -0.65 + i * 0.25,
          -1.02 + height / 2,
          0.099,
          0.003,
        );
        for (let j = 0; j < 3; j += 1)
          if (j * 0.15 < height - 0.08)
            box(
              frame,
              0.028,
              0.035,
              0.007,
              material("#e2b977", 0.8, 0, "#d98b46", 0.28),
              -0.65 + i * 0.25,
              -0.92 + j * 0.15,
              0.11,
              0.002,
            );
      }
      box(frame, 0.075, 2.26, 0.14, brightWood, 0, 0, 0.115);
      box(frame, 1.62, 0.075, 0.14, brightWood, 0, 0.02, 0.115);
      box(frame, 1.98, 0.13, 0.38, brightWood, 0, -1.2, 0.1);
    };
    makeWindow(-3.22);
    makeWindow(3.22);

    const signCanvas = document.createElement("canvas");
    signCanvas.width = 800;
    signCanvas.height = 320;
    const signPaint = signCanvas.getContext("2d");
    // The title screen carries its own logo; the wall sign would repeat it.
    if (signPaint && !attractRef.current) {
      signPaint.fillStyle = "#162521";
      signPaint.fillRect(0, 0, 800, 320);
      signPaint.strokeStyle = "#c3a16b";
      signPaint.lineWidth = 4;
      signPaint.strokeRect(17, 17, 766, 286);
      signPaint.textAlign = "center";
      signPaint.fillStyle = "#efce96";
      signPaint.font = "bold 83px Georgia, serif";
      signPaint.fillText("WHOSE", 400, 142);
      signPaint.fillText("SIDE?", 400, 247);
      const signTexture = new THREE.CanvasTexture(signCanvas);
      signTexture.colorSpace = THREE.SRGBColorSpace;
      ownedTextures.add(signTexture);
      const signMaterial = new THREE.MeshBasicMaterial({ map: signTexture });
      ownedMaterials.add(signMaterial);
      box(world, 2.86, 1.25, 0.12, brass, 0, 3.17, -4.39, 0.04);
      add(
        world,
        geometry("sign", () => new THREE.PlaneGeometry(2.76, 1.15)),
        signMaterial,
        0,
        3.17,
        -4.315,
      );
    }

    // A warm pendant reads as a real light source and frames the opposing players.
    const pendant = new THREE.Group();
    world.add(pendant);
    cylinder(pendant, 0.035, 0.035, 0.7, darkWood, 0, 4.66, 0, 10);
    cylinder(pendant, 0.64, 0.9, 0.4, brightWood, 0, 4.11, 0, 32);
    cylinder(pendant, 0.88, 0.88, 0.05, brass, 0, 3.92, 0, 32);
    cylinder(
      pendant,
      0.6,
      0.6,
      0.035,
      material("#fbdba7", 0.3, 0, "#ffc982", 1.2),
      0,
      3.88,
      0,
      32,
    );

    // Back-room furniture and plants break up the wall behind the player circle.
    box(world, 1.25, 1.32, 0.54, darkWood, 4.33, 0.67, -3.7);
    box(world, 1.32, 0.1, 0.64, brightWood, 4.33, 1.37, -3.7);
    for (let i = 0; i < 8; i += 1) {
      const h = 0.28 + (i % 3) * 0.08;
      box(
        world,
        0.11,
        h,
        0.21,
        material(["#88584a", "#c0a377", "#65796a", "#6b7881"][i % 4]),
        3.83 + i * 0.14,
        0.78,
        -3.36,
        0.006,
      );
    }
    const plant = (x: number, z: number) => {
      cylinder(world, 0.25, 0.18, 0.47, material("#a77254"), x, 0.25, z, 10);
      for (let i = 0; i < 9; i += 1) {
        const a = i * 2.4;
        const leaf = sphere(
          world,
          0.19,
          material(i % 3 ? "#54725a" : "#77906b"),
          x + Math.sin(a) * 0.2,
          0.62 + i * 0.11,
          z + Math.cos(a) * 0.15,
          7,
          5,
        );
        leaf.scale.set(0.68, 1.75, 0.5);
        leaf.rotation.z = Math.sin(a) * 0.7;
      }
    };
    plant(-4.55, -3.25);
    plant(4.56, -2.04);

    // The near wooden lip and felt fill the lower part of the first-person view.
    cylinder(world, 2.08, 2.01, 0.18, brightWood, 0, 1.05, 0, 64);
    cylinder(world, 2.0, 2.0, 0.068, darkWood, 0, 1.17, 0, 64);
    cylinder(world, 1.85, 1.85, 0.024, felt, 0, 1.216, 0, 64);
    ring(world, 1.96, 0.018, brass, 0, 1.215, 0);
    ring(world, 1.78, 0.009, material("#93b5a0"), 0, 1.232, 0);
    cylinder(world, 0.26, 0.29, 1.0, darkWood, 0, 0.54, 0, 10);
    for (let i = 0; i < 32; i += 1) {
      const a = (i * Math.PI * 2) / 32;
      cylinder(
        world,
        0.014,
        0.014,
        0.005,
        mutedBrass,
        Math.sin(a) * 1.9,
        1.235,
        Math.cos(a) * 1.9,
        6,
      );
    }
    // The shared clue deck and small chips stay in the real tabletop plane.
    for (let i = 0; i < 3; i += 1) {
      const card = box(
        world,
        0.25,
        0.012,
        0.35,
        cream,
        -0.2 + i * 0.22,
        1.24 + i * 0.003,
        -0.22 + i * 0.03,
        0.015,
      );
      card.rotation.y = -0.15 + i * 0.17;
      const symbol = sphere(world, 0.05, i === 1 ? red : ink, -0.2 + i * 0.22, 1.254 + i * 0.003, -0.22 + i * 0.03, 8, 5);
      symbol.scale.y = 0.1;
    }
    for (let pile = 0; pile < 3; pile += 1)
      for (let i = 0; i < 4 + pile; i += 1)
        cylinder(
          world,
          0.073,
          0.073,
          0.022,
          i % 2 ? cream : red,
          -0.95 + pile * 0.14,
          1.245 + i * 0.024,
          0.13 + pile * 0.08,
          16,
        );
    for (let i = 0; i < 3; i += 1) {
      cylinder(world, 0.1, 0.085, 0.15, glass, 1.03 - i * 0.13, 1.31, -0.17 + i * 0.22, 16);
      cylinder(world, 0.11, 0.11, 0.007, cream, 1.03 - i * 0.13, 1.39, -0.17 + i * 0.22, 16);
    }

    const angles = seatAngles(people.length, !overview, withHost);
    people.forEach((person, index) => {
      const angle = angles[index];
      const x = Math.sin(angle) * seatRadius;
      const z = -Math.cos(angle) * seatRadius;
      const root = new THREE.Group();
      root.position.set(x, 0, z);
      root.scale.setScalar(seatScale);
      root.rotation.y = Math.atan2(-x, -z);
      world.add(root);

      const skin = material(SKIN[index % SKIN.length]);
      const hair = material(HAIR[index % HAIR.length]);
      const coat = material(
        /^#[0-9a-fA-F]{3,8}$/.test(person.color ?? "")
          ? person.color!
          : COATS[index % COATS.length],
      );
      const shirt = material(index % 2 ? "#d8d6c2" : "#eee1c9");
      const eyes = material("#1d2428", 0.16);
      const upholstery = material("#735747");

      // A chair behind each torso makes the posture unmistakably seated.
      box(root, 1.1, 1.13, 0.18, darkWood, 0, 1.0, -0.33, 0.055);
      box(root, 0.94, 0.94, 0.06, upholstery, 0, 1.04, -0.214, 0.07);
      box(root, 1.07, 0.12, 0.64, brightWood, 0, 0.66, 0.04, 0.05);
      for (const side of [-1, 1]) {
        box(root, 0.11, 0.65, 0.11, darkWood, side * 0.49, 0.56, 0.12);
        box(root, 0.21, 0.52, 0.48, material("#3b4240"), side * 0.22, 0.74, 0.17, 0.04);
      }

      const torso = new THREE.Group();
      root.add(torso);
      box(torso, 0.91, 0.79, 0.51, coat, 0, 1.39, -0.01, 0.1);
      box(torso, 0.26, 0.65, 0.025, shirt, 0, 1.4, 0.26, 0.008);
      const lapelL = box(torso, 0.12, 0.39, 0.037, coat, -0.16, 1.58, 0.286);
      lapelL.rotation.z = 0.27;
      const lapelR = box(torso, 0.12, 0.39, 0.037, coat, 0.16, 1.58, 0.286);
      lapelR.rotation.z = -0.27;
      sphere(torso, 0.021, brass, 0, 1.16, 0.29, 8, 6);
      box(torso, 0.23, 0.16, 0.18, skin, 0, 1.84, 0.01, 0.035);

      const leftArm = new THREE.Group();
      leftArm.position.set(-0.54, 1.62, 0.02);
      torso.add(leftArm);
      const sleeveL = box(leftArm, 0.3, 0.59, 0.34, coat, -0.015, -0.26, 0.18, 0.06);
      sleeveL.rotation.x = -0.37;
      sleeveL.rotation.z = -0.22;
      box(leftArm, 0.26, 0.2, 0.26, skin, -0.07, -0.55, 0.41, 0.06);

      const rightArm = new THREE.Group();
      rightArm.position.set(0.54, 1.62, 0.02);
      torso.add(rightArm);
      const sleeveR = box(rightArm, 0.3, 0.59, 0.34, coat, 0.015, -0.26, 0.18, 0.06);
      sleeveR.rotation.x = -0.37;
      sleeveR.rotation.z = 0.22;
      box(rightArm, 0.26, 0.2, 0.26, skin, 0.07, -0.55, 0.41, 0.06);

      const head = new THREE.Group();
      head.position.set(0, 2.08, 0.05);
      torso.add(head);
      box(head, 0.72, 0.72, 0.67, skin, 0, 0, 0, 0.1);
      box(head, 0.078, 0.105, 0.025, eyes, -0.145, 0.036, 0.347, 0.013);
      box(head, 0.078, 0.105, 0.025, eyes, 0.145, 0.036, 0.347, 0.013);
      box(head, 0.12, 0.025, 0.02, hair, -0.145, 0.154, 0.348, 0.007);
      box(head, 0.12, 0.025, 0.02, hair, 0.145, 0.154, 0.348, 0.007);
      box(head, 0.095, 0.07, 0.065, skin, 0, -0.062, 0.365, 0.02);
      box(head, 0.13, 0.023, 0.019, material("#865a50"), 0, -0.18, 0.35, 0.005);
      box(head, 0.12, 0.19, 0.14, skin, -0.39, -0.04, 0, 0.045);
      box(head, 0.12, 0.19, 0.14, skin, 0.39, -0.04, 0, 0.045);
      box(head, 0.76, 0.19, 0.71, hair, 0, 0.33, -0.025, 0.09);
      box(head, 0.73, 0.19, 0.19, hair, 0, 0.24, -0.28, 0.055);
      if (index % 5 === 0) {
        box(head, 0.8, 0.23, 0.75, material("#8c4d45"), 0, 0.38, -0.02, 0.11);
        box(head, 0.8, 0.11, 0.79, material("#a96557"), 0, 0.29, 0.02, 0.045);
      } else if (index % 5 === 1) {
        for (let n = 0; n < 5; n += 1)
          sphere(head, 0.135, hair, -0.29 + n * 0.145, 0.36 + (n % 2) * 0.035, 0.18, 8, 6);
      } else if (index % 5 === 2) {
        for (const eyeX of [-0.145, 0.145]) {
          ring(head, 0.115, 0.013, material("#4d4c44", 0.4, 0.2), eyeX, 0.045, 0.365, false);
        }
        box(head, 0.09, 0.02, 0.025, ink, 0, 0.045, 0.37);
      } else if (index % 5 === 3) {
        box(head, 0.16, 0.41, 0.27, hair, -0.34, 0.02, -0.08, 0.045);
        box(head, 0.16, 0.41, 0.27, hair, 0.34, 0.02, -0.08, 0.045);
      } else {
        box(head, 0.79, 0.19, 0.78, material("#77715f"), 0, 0.39, -0.01, 0.09);
        box(head, 0.54, 0.055, 0.28, material("#77715f"), 0, 0.32, 0.39, 0.025);
      }

      // A hidden selection ring lights the person being questioned or chosen.
      const halo = ring(
        root,
        0.52,
        0.028,
        material("#edc27f", 0.4, 0.2, "#eab773", 0.75),
        0,
        2.12,
        -0.2,
        false,
      );
      halo.visible = false;
      root.traverse((part) => {
        if (part instanceof THREE.Mesh && part !== halo) {
          part.userData.playerUid = person.uid;
          selectable.push(part);
        }
      });
      avatars.push({
        uid: person.uid,
        root,
        head,
        leftArm,
        rightArm,
        halo,
        label: new THREE.Vector3(x, 2.62 * seatScale, z),
        index,
      });
    });

    // The AI moderator: an alarm clock on the chair across the table, with a face, real hands and bells.
    let clock: {
      body: THREE.Group;
      hour: THREE.Group;
      minute: THREE.Group;
      second: THREE.Group;
      bells: { group: THREE.Group; side: number }[];
      halo: THREE.Mesh;
      anchor: THREE.Vector3;
    } | null = null;
    if (withHost) {
      const z = -seatRadius;
      const root = new THREE.Group();
      root.position.set(0, 0, z);
      root.scale.setScalar(seatScale);
      world.add(root);
      const upholstery = material("#735747");
      box(root, 1.1, 1.13, 0.18, darkWood, 0, 1.0, -0.33, 0.055);
      box(root, 0.94, 0.94, 0.06, upholstery, 0, 1.04, -0.214, 0.07);
      box(root, 1.07, 0.12, 0.64, brightWood, 0, 0.66, 0.04, 0.05);
      for (const side of [-1, 1]) box(root, 0.11, 0.65, 0.11, darkWood, side * 0.49, 0.56, 0.12);

      const body = new THREE.Group();
      root.add(body);
      const casing = material("#3f6f8a", 0.5, 0.15);
      // A robot sitting like everyone else: a body and arms, and an alarm clock for a head.
      const R = 0.56;
      const cy = 2.32;
      const cz = 0.04;
      box(body, 0.86, 0.78, 0.5, casing, 0, 1.39, -0.01, 0.12);
      box(body, 0.46, 0.4, 0.03, material("#2f5568", 0.4, 0.2), 0, 1.42, 0.25, 0.04);
      for (const [bx, color] of [[-0.12, "#e6b85c"], [0, "#984e46"], [0.12, "#7fc79c"]] as const)
        sphere(body, 0.045, material(color, 0.35, 0.1, color, 0.35), bx, 1.48, 0.27, 10, 8);
      cylinder(body, 0.1, 0.12, 0.22, brass, 0, 1.86, 0, 12);
      for (const side of [-1, 1]) {
        const arm = box(body, 0.24, 0.56, 0.28, casing, side * 0.55, 1.36, 0.15, 0.06);
        arm.rotation.x = -0.37;
        arm.rotation.z = side * 0.18;
        sphere(body, 0.12, brass, side * 0.6, 1.1, 0.38, 10, 8);
      }
      const shell = cylinder(body, R, R, 0.28, casing, 0, cy, cz, 48);
      shell.rotation.x = Math.PI / 2;
      ring(body, R, 0.05, brass, 0, cy, cz + 0.14, false);
      // The face: ticks, 12, two eyes and a smile, "AI 사회자".
      const faceCanvas = document.createElement("canvas");
      faceCanvas.width = faceCanvas.height = 512;
      const paint = faceCanvas.getContext("2d");
      if (paint) {
        paint.fillStyle = "#f6ecd6";
        paint.beginPath();
        paint.arc(256, 256, 256, 0, Math.PI * 2);
        paint.fill();
        paint.strokeStyle = "#2b2a28";
        for (let i = 0; i < 60; i += 1) {
          const a = (i / 60) * Math.PI * 2;
          const long = i % 5 === 0;
          paint.lineWidth = long ? 9 : 4;
          paint.beginPath();
          paint.moveTo(256 + Math.sin(a) * 236, 256 - Math.cos(a) * 236);
          paint.lineTo(256 + Math.sin(a) * (long ? 200 : 218), 256 - Math.cos(a) * (long ? 200 : 218));
          paint.stroke();
        }
        paint.fillStyle = "#2b2a28";
        paint.textAlign = "center";
        paint.font = "bold 62px Georgia, serif";
        paint.fillText("12", 256, 112);
        for (const ex of [176, 336]) {
          paint.beginPath();
          paint.ellipse(ex, 200, 22, 30, 0, 0, Math.PI * 2);
          paint.fill();
        }
        paint.fillStyle = "#e8a08a";
        for (const ex of [140, 372]) {
          paint.beginPath();
          paint.ellipse(ex, 262, 26, 14, 0, 0, Math.PI * 2);
          paint.fill();
        }
        paint.strokeStyle = "#2b2a28";
        paint.lineWidth = 9;
        paint.beginPath();
        paint.arc(256, 300, 56, 0.15 * Math.PI, 0.85 * Math.PI);
        paint.stroke();
        paint.fillStyle = "#3f6f8a";
        paint.font = "bold 44px sans-serif";
        paint.fillText("AI 사회자", 256, 420);
      }
      const faceTexture = new THREE.CanvasTexture(faceCanvas);
      faceTexture.colorSpace = THREE.SRGBColorSpace;
      ownedTextures.add(faceTexture);
      const faceMaterial = new THREE.MeshStandardMaterial({ map: faceTexture, roughness: 0.8 });
      ownedMaterials.add(faceMaterial);
      add(body, geometry("clock-face", () => new THREE.CircleGeometry(R - 0.05, 48)), faceMaterial, 0, cy, cz + 0.142);
      const hand = (length: number, width: number, surface: THREE.Material, depth: number) => {
        const pivot = new THREE.Group();
        pivot.position.set(0, cy, cz + depth);
        body.add(pivot);
        box(pivot, width, length, 0.018, surface, 0, length / 2 - 0.05, 0, 0.006);
        return pivot;
      };
      const hour = hand(0.25, 0.055, ink, 0.16);
      const minute = hand(0.37, 0.038, ink, 0.18);
      const second = hand(0.42, 0.016, red, 0.2);
      sphere(body, 0.04, brass, 0, cy, cz + 0.215, 10, 8);
      // Alarm bells and a little knob on top.
      const bells: { group: THREE.Group; side: number }[] = [];
      for (const side of [-1, 1]) {
        const group = new THREE.Group();
        group.position.set(side * 0.33, cy + R - 0.02, cz);
        group.rotation.z = -side * 0.45;
        body.add(group);
        const dome = sphere(group, 0.18, brass, 0, 0.04, 0, 16, 10);
        dome.scale.set(1, 0.78, 1);
        cylinder(group, 0.03, 0.03, 0.12, mutedBrass, 0, -0.1, 0, 8);
        bells.push({ group, side });
      }
      cylinder(body, 0.025, 0.025, 0.16, brass, 0, cy + R + 0.06, cz, 8);
      sphere(body, 0.05, red, 0, cy + R + 0.15, cz, 10, 8);
      // Lit around the face while a tap adds time.
      const halo = ring(root, R + 0.14, 0.03, material("#edc27f", 0.4, 0.2, "#eab773", 0.9), 0, cy, cz + 0.08, false);
      halo.visible = false;
      root.traverse((part) => {
        if (part instanceof THREE.Mesh && part !== halo) {
          part.userData.playerUid = HOST_ID;
          selectable.push(part);
        }
      });
      clock = { body, hour, minute, second, bells, halo, anchor: new THREE.Vector3(0, (cy + R + 0.32) * seatScale, z) };
    }

    // The unseen local avatar's sleeves remain in the foreground.
    const ownCoat = material(
      /^#[0-9a-fA-F]{3,8}$/.test(selfColor ?? "") ? selfColor! : "#617885",
    );
    const ownSkin = material("#d7a37e");
    // Nobody sits in the near seat on the title screen. Each arm turns at the shoulder,
    // so the right one can point at someone across the table.
    const shoulder = new THREE.Vector3(0.83, 1.145, 3.14);
    const armRest = new THREE.Vector3(0.47 - 0.83, 1.18 - 1.145, 2.05 - 3.14).normalize();
    let rightArm: THREE.Group | null = null;
    let finger: THREE.Mesh | null = null;
    // The cards are the focus, not my own body: the arms only show while pointing (voting).
    const ownArms: THREE.Group[] = [];
    for (const side of noSeat ? [] : [-1, 1]) {
      const pivot = new THREE.Group();
      pivot.position.set(side * shoulder.x, shoulder.y, shoulder.z);
      pivot.visible = false;
      ownArms.push(pivot);
      world.add(pivot);
      const at = (x: number, y: number, z: number) => [x - side * shoulder.x, y - shoulder.y, z - shoulder.z] as const;
      const arm = box(pivot, 0.34, 0.27, 1.15, ownCoat, ...at(side * 0.68, 1.145, 2.59), 0.095);
      arm.rotation.y = side * 0.27;
      box(pivot, 0.24, 0.16, 0.36, ownSkin, ...at(side * 0.47, 1.18, 2.05), 0.075);
      box(pivot, 0.29, 0.055, 0.17, cream, ...at(side * 0.57, 1.21, 2.25), 0.018);
      if (side === 1) {
        rightArm = pivot;
        finger = box(pivot, 0.07, 0.07, 0.2, ownSkin, ...at(0.47 + armRest.x * 0.26, 1.2, 2.05 + armRest.z * 0.26), 0.03);
        finger.rotation.y = 0.32;
        finger.visible = false;
      }
    }
    let point = 0;
    let lastPoint: string | undefined;
    const aimTurn = new THREE.Quaternion();
    const restTurn = new THREE.Quaternion();
    const headSpot = new THREE.Vector3();
    const plates: { label: HTMLDivElement; x: number; y: number; ahead: boolean }[] = [];
    let width = 1;
    let height = 1;
    let frame = 0;
    let isVisible = true;
    let isDocumentVisible = !document.hidden;
    let needsRender = true;
    let lastRender = 0;
    let lastFocus: string | undefined;
    let lastPhase: string | undefined;
    let hoverUid: string | null = null;
    let down = false;
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let lastX = 0;
    let lastY = 0;
    let yawTarget = 0;
    let pitchTarget = LEVEL_PITCH;
    let yaw = 0;
    let pitch = LEVEL_PITCH;
    let baseFov = 64;
    let fov = 64;
    let fovTarget = 64;
    let aimedFocus: string | undefined;
    let aimedMode: string | undefined;
    // Neighbours sit at the sides now, so the seat turns further to see them.
    const YAW_MAX = overview ? 0.6 : 1.0;
    const pointer = new THREE.Vector2();
    const raycaster = new THREE.Raycaster();
    const screen = new THREE.Vector3();
    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    let stopMotion = reducedMotion || motionQuery.matches;
    const onMotion = () => {
      stopMotion = reducedMotion || motionQuery.matches;
      needsRender = true;
    };
    motionQuery.addEventListener("change", onMotion);
    const resize = () => {
      width = Math.max(host.clientWidth, 1);
      height = Math.max(host.clientHeight, 1);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      baseFov = overview ? 52 : width < 620 ? 86 : width < 900 ? 74 : 70;
      aimedMode = undefined;
      camera.updateProjectionMatrix();
      pendant.visible = width >= 620;
      host.classList.toggle("is-narrow", width < 620);
      needsRender = true;
    };
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(host);
    resize();
    const visibilityObserver = new IntersectionObserver(([entry]) => {
      isVisible = entry.isIntersecting;
      needsRender = true;
    });
    visibilityObserver.observe(host);
    const onVisibility = () => {
      isDocumentVisible = !document.hidden;
      needsRender = true;
    };
    document.addEventListener("visibilitychange", onVisibility);

    const aim = (event: PointerEvent) => {
      const bounds = renderer.domElement.getBoundingClientRect();
      pointer.set(
        ((event.clientX - bounds.left) / bounds.width) * 2 - 1,
        -((event.clientY - bounds.top) / bounds.height) * 2 + 1,
      );
      raycaster.setFromCamera(pointer, camera);
    };
    const pick = (event: PointerEvent) => {
      aim(event);
      return raycaster.intersectObjects(selectable, false)[0]?.object.userData
        .playerUid as string | undefined;
    };
    const onPointerMove = (event: PointerEvent) => {
      needsRender = true;
      if (down) {
        yawTarget = THREE.MathUtils.clamp(
          yawTarget - (event.clientX - lastX) * 0.0046,
          -YAW_MAX,
          YAW_MAX,
        );
        pitchTarget = THREE.MathUtils.clamp(
          pitchTarget + (event.clientY - lastY) * 0.003,
          -0.18,
          0.19,
        );
        lastX = event.clientX;
        lastY = event.clientY;
        if (Math.hypot(event.clientX - startX, event.clientY - startY) > 6)
          dragging = true;
        return;
      }
      const next = pick(event) ?? null;
      if (next !== hoverUid) {
        hoverUid = next;
        setHovered(next);
      }
      renderer.domElement.style.cursor = next && (next !== HOST_ID || hostPropsRef.current?.clickable) ? "pointer" : "grab";
    };
    const onPointerDown = (event: PointerEvent) => {
      down = true;
      dragging = false;
      startX = lastX = event.clientX;
      startY = lastY = event.clientY;
      renderer.domElement.setPointerCapture(event.pointerId);
      renderer.domElement.style.cursor = "grabbing";
    };
    const onPointerUp = (event: PointerEvent) => {
      if (!dragging) {
        const selected = pick(event);
        if (selected === HOST_ID) hostPropsRef.current?.onClick();
        else if (selected) selectRef.current?.(selected);
      }
      down = false;
      if (renderer.domElement.hasPointerCapture(event.pointerId))
        renderer.domElement.releasePointerCapture(event.pointerId);
      renderer.domElement.style.cursor = hoverUid && (hoverUid !== HOST_ID || hostPropsRef.current?.clickable) ? "pointer" : "grab";
    };
    const onPointerLeave = () => {
      hoverUid = null;
      setHovered(null);
      needsRender = true;
    };
    const onPointerCancel = () => {
      down = false;
      dragging = false;
    };
    renderer.domElement.addEventListener("pointermove", onPointerMove);
    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    renderer.domElement.addEventListener("pointerup", onPointerUp);
    renderer.domElement.addEventListener("pointerleave", onPointerLeave);
    renderer.domElement.addEventListener("pointercancel", onPointerCancel);
    resetRef.current = () => {
      yawTarget = 0;
      pitchTarget = LEVEL_PITCH;
      fovTarget = baseFov;
      hoverUid = null;
      setHovered(null);
      needsRender = true;
    };

    const startTime = performance.now();
    const animate = () => {
      frame = requestAnimationFrame(animate);
      if (!isVisible || !isDocumentVisible) return;
      const now = performance.now();
      if (
        stopMotion &&
        !needsRender &&
        lastFocus === focusRef.current &&
        lastPhase === phaseRef.current &&
        lastPoint === pointRef.current &&
        aimedMode === cameraModeRef.current
      )
        return;
      // Behind a mission card the room is dimmed and barely moves; redraw it less often.
      const fps = software ? 12 : cameraModeRef.current === "mission" ? 15 : 30;
      if (!stopMotion && now - lastRender < 1000 / fps) return;
      const delta = Math.min((now - lastRender) / 1000, 0.1);
      lastRender = now;
      lastFocus = focusRef.current;
      lastPhase = phaseRef.current;
      lastPoint = pointRef.current;
      needsRender = false;
      const t = stopMotion ? 0 : (now - startTime) / 1000;
      if (aimedFocus !== focusRef.current || aimedMode !== cameraModeRef.current) {
        // Turn the seat toward whoever was picked, then return to the table for missions.
        aimedFocus = focusRef.current;
        aimedMode = cameraModeRef.current;
        const target = avatars.find((avatar) => avatar.uid === aimedFocus);
        if (target && !overview && (aimedMode === "table" || aimedMode === "review")) {
          const dx = target.root.position.x;
          const dz = 3.25 - target.root.position.z;
          // In review the panel covers the lower screen, so look lower to lift the face into view.
          const lift = aimedMode === "review" ? (width < 620 ? 0.13 : 0.07) : 0;
          yawTarget = THREE.MathUtils.clamp(Math.atan2(dx, dz), -YAW_MAX, YAW_MAX);
          // Zoom in on people across the table, not on a neighbour who is already close.
          fovTarget = Math.hypot(dx, dz) < 3 ? baseFov : baseFov * (width < 620 ? 0.66 : 0.72);
          // The cards float over the bottom of the view (`--deck-h`, set by the deck): look down just
          // enough that the face sits in the middle of the space above them.
          const cover = Math.min(0.6, (parseFloat(getComputedStyle(host).getPropertyValue("--deck-h")) || 0) / height);
          const overCards = Math.atan(cover * Math.tan(THREE.MathUtils.degToRad(fovTarget / 2)));
          pitchTarget = THREE.MathUtils.clamp(Math.atan2(2.05 * seatScale - eyeHeight, Math.hypot(dx, dz)) - lift - overCards, -0.5, 0.19);
        } else {
          yawTarget = 0;
          pitchTarget = aimedMode === "mission" ? LEVEL_PITCH - 0.035 : LEVEL_PITCH;
          fovTarget = baseFov;
        }
      }
      if (attractRef.current && !stopMotion) {
        // Title screen: a slow look from one side of the table to the other.
        yawTarget = Math.sin(t * 0.13) * 0.42;
        pitchTarget = -0.05 + Math.sin(t * 0.09) * 0.025;
      }
      // Camera moves ease more slowly than drag so focus changes read as a deliberate turn.
      const smooth = stopMotion ? 1 : 1 - Math.exp(-delta * (down ? 8 : 4.6));
      yaw += (yawTarget - yaw) * smooth;
      pitch += (pitchTarget - pitch) * smooth;
      fov += (fovTarget - fov) * smooth;
      if (Math.abs(camera.fov - fov) > 0.01) {
        camera.fov = fov;
        camera.updateProjectionMatrix();
      }
      if (overview) {
        // From above and behind the empty near edge, circling the table when dragged.
        camera.position.set(Math.sin(yaw) * 5.2, 6.4 + pitch * 4, Math.cos(yaw) * 5.2);
        camera.lookAt(0, 0.8, -0.3);
      } else {
        camera.position.set(0, eyeHeight + (stopMotion ? 0 : Math.sin(t * 1.3) * 0.008), 3.25);
        camera.lookAt(
          camera.position.x + Math.sin(yaw) * 5,
          camera.position.y + Math.sin(pitch) * 5,
          camera.position.z - Math.cos(yaw) * 5,
        );
      }
      camera.updateMatrixWorld();
      const armSpeed = stopMotion ? 1 : 1 - Math.exp(-delta * 11);
      // Voting: the right arm swings up and points at the chosen person.
      if (rightArm && finger) {
        const target = avatars.find((avatar) => avatar.uid === pointRef.current);
        if (target) {
          target.head.getWorldPosition(headSpot);
          aimTurn.setFromUnitVectors(armRest, headSpot.sub(rightArm.position).normalize());
        }
        const goal = target ? 1 : 0;
        point += (goal - point) * armSpeed;
        if (Math.abs(goal - point) < 0.001) point = goal;
        else needsRender = true;
        rightArm.quaternion.slerpQuaternions(restTurn, aimTurn, point);
        finger.visible = point > 0.5;
        for (const arm of ownArms) arm.visible = arm === rightArm && point > 0.01;
      }
      for (const avatar of avatars) {
        avatar.head.rotation.y = stopMotion
          ? 0
          : Math.sin(t * 0.7 + avatar.index * 1.7) * 0.065;
        avatar.head.rotation.z = stopMotion
          ? 0
          : Math.sin(t * 0.9 + avatar.index) * 0.025;
        avatar.leftArm.rotation.x = stopMotion
          ? 0
          : Math.sin(t * 0.82 + avatar.index) * 0.042;
        avatar.rightArm.rotation.x = stopMotion
          ? 0
          : Math.sin(t * 0.82 + avatar.index + 1.3) * 0.042;
        const focused =
          focusRef.current === avatar.uid || hoverUid === avatar.uid || pointRef.current === avatar.uid;
        avatar.halo.visible = focused;
        avatar.root.scale.setScalar(seatScale * (focused ? 1.025 : 1));
        const label = labelRefs.current.get(avatar.uid);
        if (label) {
          screen.copy(avatar.label).project(camera);
          plates.push({ label, x: (screen.x * 0.5 + 0.5) * width, y: (-screen.y * 0.5 + 0.5) * height, ahead: screen.z < 1 });
        }
      }
      if (clock) {
        const hostNow = hostPropsRef.current;
        const day = new Date();
        const sec = day.getSeconds() + day.getMilliseconds() / 1000;
        const min = day.getMinutes() + sec / 60;
        clock.second.rotation.z = -(sec / 60) * Math.PI * 2;
        clock.minute.rotation.z = -(min / 60) * Math.PI * 2;
        clock.hour.rotation.z = -(((day.getHours() % 12) + min / 60) / 12) * Math.PI * 2;
        const talking = Boolean(hostNow?.speaking) && !stopMotion;
        for (const bell of clock.bells) bell.group.rotation.z = -bell.side * 0.45 + (talking ? Math.sin(t * 38 + bell.side) * 0.14 : 0);
        clock.body.position.y = talking ? Math.abs(Math.sin(t * 9)) * 0.05 : stopMotion ? 0 : Math.sin(t * 1.4) * 0.012;
        const offer = Boolean(hostNow?.clickable);
        clock.halo.visible = offer || hoverUid === HOST_ID;
        clock.halo.scale.setScalar(offer && !stopMotion ? 1 + Math.sin(t * 4) * 0.04 : 1);
        if (talking || offer) needsRender = true;
        const bubble = bubbleRef.current;
        if (bubble) {
          screen.copy(clock.anchor).project(camera);
          const w = bubble.offsetWidth;
          const h = bubble.offsetHeight;
          const bx = THREE.MathUtils.clamp((screen.x * 0.5 + 0.5) * width, w / 2 + 8, width - w / 2 - 8);
          const by = Math.max((-screen.y * 0.5 + 0.5) * height, h + 8);
          bubble.style.transform = `translate(${Math.round(bx)}px, ${Math.round(by)}px) translate(-50%, -100%)`;
          bubble.style.opacity = screen.z < 1 ? "1" : "0";
        }
      }
      // Name plates never cover each other: going left to right, a plate that would overlap one
      // already placed moves up above it.
      plates.sort((a, b) => a.x - b.x);
      const placed: [number, number, number, number][] = [];
      for (const plate of plates) {
        const w = plate.label.offsetWidth;
        const h = plate.label.offsetHeight;
        let y = plate.y;
        for (let tries = 0; tries < 6; tries += 1) {
          const hit = placed.find(([l, r, top, bottom]) => plate.x - w / 2 < r && plate.x + w / 2 > l && y - h < bottom && y > top);
          if (!hit) break;
          y = hit[2] - 4;
        }
        const shown = plate.ahead && plate.x > 24 && plate.x < width - 24 && y - h > -4 && plate.y < height - 30;
        if (shown) placed.push([plate.x - w / 2 - 3, plate.x + w / 2 + 3, y - h, y]);
        // Whole pixels keep plates steady while the camera breathes.
        plate.label.style.transform = `translate(${Math.round(plate.x)}px, ${Math.round(y)}px) translate(-50%, -100%)`;
        plate.label.style.opacity = shown ? "1" : "0";
        plate.label.style.pointerEvents = shown ? "auto" : "none";
      }
      plates.length = 0;
      renderer.render(scene, camera);
    };
    animate();
    const onContextLost = (event: Event) => {
      event.preventDefault();
      setFailed(true);
    };
    const onContextRestored = () => {
      setFailed(false);
      needsRender = true;
    };
    renderer.domElement.addEventListener("webglcontextlost", onContextLost);
    renderer.domElement.addEventListener("webglcontextrestored", onContextRestored);

    return () => {
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      visibilityObserver.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      motionQuery.removeEventListener("change", onMotion);
      renderer.domElement.removeEventListener("pointermove", onPointerMove);
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer.domElement.removeEventListener("pointerup", onPointerUp);
      renderer.domElement.removeEventListener("pointerleave", onPointerLeave);
      renderer.domElement.removeEventListener("pointercancel", onPointerCancel);
      renderer.domElement.removeEventListener("webglcontextlost", onContextLost);
      renderer.domElement.removeEventListener("webglcontextrestored", onContextRestored);
      ownedGeometries.forEach((item) => item.dispose());
      ownedMaterials.forEach((item) => item.dispose());
      ownedTextures.forEach((item) => item.dispose());
      key.shadow.map?.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
      scene.clear();
      resetRef.current = () => {};
    };
  }, [peopleKey, selfColor, quality, reducedMotion, overview, withHost]);

  return (
    <div className={`immersive-scene${attract ? " attract" : ""}`} ref={hostRef}>
      <div className="immersive-scene__vignette" aria-hidden="true" />
      {failed ? (
        <div className="immersive-scene__fallback" role="img" aria-label="원탁에 앉아 다른 플레이어와 마주 보는 게임 장면">
          {!attract && <span>WHOSE SIDE?</span>}
          {!attract && <p>이 기기에서는 3D 원탁을 그릴 수 없어요. 아래 진행 화면으로 그대로 참여할 수 있어요.</p>}
        </div>
      ) : attract ? null : (
        <div className="immersive-scene__labels" aria-label="원탁의 참가자">
          {people.map((person) => {
            const active = focusPlayerUid === person.uid || activePlayer === person.uid || pointAt === person.uid || hovered === person.uid;
            return (
              <div
                key={person.uid}
                ref={(node) => {
                  if (node) labelRefs.current.set(person.uid, node);
                  else labelRefs.current.delete(person.uid);
                }}
                className={`table-label${active ? " is-active" : ""}`}
                data-player-uid={person.uid}
              >
                <button
                  type="button"
                  className={`immersive-scene__name${active ? " immersive-scene__name--active" : ""}`}
                  onClick={() => onPlayerSelect?.(person.uid)}
                  aria-label={`${person.nickname}${person.tag ? ` (${person.tag})` : ""} 선택`}
                  aria-pressed={onPlayerSelect ? (focusPlayerUid ?? activePlayer) === person.uid : undefined}
                  style={{ "--avatar-color": person.color || COATS[0] } as React.CSSProperties}
                >
                  <span className="immersive-scene__name-dot" />
                  <span className="table-nick">
                    {person.order && <span className="table-order">{person.order}</span>}
                    {person.nickname}
                  </span>
                  {person.tag && <span className="table-tag">{person.tag}</span>}
                  {person.status && <span className={`table-status ${person.status.tone}`}>{person.status.label}</span>}
                </button>
              </div>
            );
          })}
          {withHost && host && (
            <div ref={bubbleRef} className={`host-bubble${host.hint ? " is-hint" : ""}${host.speaking ? " is-speaking" : ""}`} data-testid="ai-host">
              <div className="host-bubble__head">
                <span>AI 사회자</span>
                {host.voice && (
                  <button type="button" className="host-bubble__voice" data-testid="ai-host-voice" onClick={host.toggleVoice} aria-pressed={host.voiceOn}>
                    {host.voiceOn ? "음성 끄기" : "음성 켜기"}
                  </button>
                )}
              </div>
              {host.clickable && host.hint ? (
                <button type="button" className="host-bubble__text" data-testid="ai-host-add" onClick={host.onClick}>
                  {host.bubble}
                </button>
              ) : (
                <p className="host-bubble__text" data-testid="ai-host-text" aria-live="polite">
                  {host.bubble}
                </p>
              )}
            </div>
          )}
        </div>
      )}
      {!attract && (
      <div className="immersive-scene__controls">
        {phase !== "vote" && <span className="immersive-scene__hint">드래그해서 둘러보기 · 사람을 누르면 그쪽을 봐요</span>}
        <button
          className="immersive-scene__reset"
          type="button"
          onClick={() => resetRef.current()}
          aria-label="정면 보기"
          title="정면 보기"
        >
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M4 11a8 8 0 1 1 2.3 6M4 5v6h6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      )}
    </div>
  );
}
