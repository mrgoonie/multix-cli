/**
 * GLB and self-contained glTF models: turn, zoom, and play their animation.
 * Nothing outside the file is loaded; a model that needs other files fails.
 */

import { MeshoptDecoder } from "meshoptimizer";
import {
  AnimationMixer,
  Box3,
  type BufferGeometry,
  LoadingManager,
  type Mesh,
  PMREMGenerator,
  PerspectiveCamera,
  Scene,
  Spherical,
  Timer,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { FrameTools } from "./frame.js";
import { button, el, fill } from "./shared/dom.js";
import type { ShowMessage } from "./shared/types.js";

const TURN = Math.PI / 12;

export async function show({ bytes, name, texts: t }: ShowMessage, { view }: FrameTools) {
  const manager = new LoadingManager();
  manager.setURLModifier((url) => {
    if (/^(?:blob|data):/.test(url)) return url;
    throw new Error("The model needs another file");
  });
  const loader = new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder);
  const model = await loader.parseAsync(bytes, "");

  const canvas = el("canvas", {
    tabindex: "0",
    role: "img",
    "aria-label": `${name}. ${t.modelKeys}`,
  });
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
  const scene = new Scene();
  const room = new PMREMGenerator(renderer);
  scene.environment = room.fromScene(new RoomEnvironment(), 0.04).texture;
  room.dispose();
  scene.add(model.scene);

  // Models come in every size and place: look at this one from where all of it fits.
  const box = new Box3().setFromObject(model.scene);
  if (box.isEmpty()) throw new Error("There is nothing to see in this model");
  const middle = box.getCenter(new Vector3());
  const radius = Math.max(box.getSize(new Vector3()).length() / 2, 1e-6);
  const camera = new PerspectiveCamera(40, 1, radius / 100, radius * 100);
  const controls = new OrbitControls(camera, canvas);
  controls.minDistance = radius * 0.2;
  controls.maxDistance = radius * 12;

  let waiting = false;
  /** Draw once, soon; a still model costs nothing. */
  const draw = () => {
    if (waiting) return;
    waiting = true;
    requestAnimationFrame(() => {
      waiting = false;
      renderer.render(scene, camera);
    });
  };
  controls.addEventListener("change", draw);

  function reset(): void {
    const narrow = Math.min(1, camera.aspect);
    const distance = (radius / Math.sin((camera.fov * Math.PI) / 360) / narrow) * 1.05;
    camera.position.copy(middle).addScaledVector(new Vector3(0.55, 0.35, 1).normalize(), distance);
    controls.target.copy(middle);
    controls.update();
    draw();
  }
  function look(change: (from: Spherical) => void): void {
    const from = new Spherical().setFromVector3(camera.position.clone().sub(controls.target));
    change(from);
    from.radius = Math.min(Math.max(from.radius, controls.minDistance), controls.maxDistance);
    camera.position.setFromSpherical(from.makeSafe()).add(controls.target);
    controls.update();
    draw();
  }
  const turn = (across: number, up = 0) =>
    look((from) => {
      from.theta += across * TURN;
      from.phi += up * TURN;
    });
  const zoom = (factor: number) =>
    look((from) => {
      from.radius *= factor;
    });

  canvas.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const keys: Record<string, () => void> = {
      ArrowLeft: () => turn(-1),
      ArrowRight: () => turn(1),
      ArrowUp: () => turn(0, -1),
      ArrowDown: () => turn(0, 1),
      "+": () => zoom(0.8),
      "=": () => zoom(0.8),
      "-": () => zoom(1.25),
      "0": reset,
    };
    const act = keys[event.key];
    if (!act) return;
    event.preventDefault();
    act();
  });

  // Animations wait for somebody to start them, whatever the motion setting is.
  const [clip] = model.animations;
  let play: HTMLButtonElement | null = null;
  if (clip) {
    const mixer = new AnimationMixer(model.scene);
    mixer.clipAction(clip).play();
    const timer = new Timer();
    let moving = false;
    const move = () => {
      if (!moving) return;
      timer.update();
      mixer.update(timer.getDelta());
      draw();
      requestAnimationFrame(move);
    };
    play = button(t.play, () => {
      moving = !moving;
      (play as HTMLButtonElement).textContent = moving ? t.pause : t.play;
      timer.reset();
      move();
    });
  }

  let triangles = 0;
  model.scene.traverse((part) => {
    const geometry = (part as Mesh).geometry as BufferGeometry | undefined;
    const points = geometry?.index?.count ?? geometry?.attributes.position?.count ?? 0;
    triangles += Math.floor(points / 3);
  });
  const stage = el("div", { class: "model" }, canvas);
  view.replaceChildren(
    stage,
    el(
      "div",
      { class: "row bar" },
      play,
      button(t.turnLeft, () => turn(-1), {}, "\u21ba"),
      button(t.turnRight, () => turn(1), {}, "\u21bb"),
      button(t.zoomOut, () => zoom(1.25), {}, "\u2212"),
      button(t.zoomIn, () => zoom(0.8), {}, "+"),
      button(t.fit, reset),
      el(
        "span",
        { class: "muted" },
        fill(t.triangles, { n: triangles.toLocaleString(document.documentElement.lang) }),
      ),
    ),
  );
  let placed = false;
  new ResizeObserver(() => {
    const { clientWidth: width, clientHeight: height } = stage;
    if (!width || !height) return;
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    if (!placed) reset();
    placed = true;
    draw();
  }).observe(stage);
}
