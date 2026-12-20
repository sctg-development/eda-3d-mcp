/**
 * Three.js scene that displays a {@link StepModel}.
 *
 * Framework-agnostic on purpose: React only owns the canvas element and calls
 * the setters below. The scene is Z-up like KiCad and STEP files, so a model
 * appears the way it does in the PCB editor without being rotated.
 *
 * Rendering is on demand: the loop redraws only when the orbit controls moved
 * or a setter changed something, so an idle viewer costs no GPU time.
 */
import {
  AmbientLight,
  Box3,
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  EdgesGeometry,
  GridHelper,
  Group,
  HemisphereLight,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshPhongMaterial,
  PerspectiveCamera,
  Scene,
  SRGBColorSpace,
  Sphere,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { ShadeMode, StepModel, ViewPreset } from "./types";

/** Direction (from the model centre toward the camera) of each preset. */
const VIEW_DIRECTIONS: Record<ViewPreset, readonly [number, number, number]> = {
  iso: [1.1, -1.3, 0.9],
  // A tiny Y offset avoids the degenerate "looking exactly along up" case of OrbitControls.
  top: [0, -0.0001, 1],
  front: [0, -1, 0],
  right: [1, 0, 0],
};

/** Crease angle above which an edge is drawn in "edges" mode. */
const EDGE_THRESHOLD_DEGREES = 25;

export class StepScene {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(35, 1, 0.1, 1000);
  private readonly controls: OrbitControls;
  private readonly resizeObserver: ResizeObserver;
  private modelGroup: Group | null = null;
  private edgeGroup: Group | null = null;
  private grid: GridHelper | null = null;
  private bounds: Sphere | null = null;
  private box: Box3 | null = null;
  private mode: ShadeMode = "shaded";
  private edgesOn = false;
  private gridOn = true;
  private dirty = true;
  private frame = 0;
  private disposed = false;

  /**
   * @param canvas Canvas to draw on. Its parent element drives the size.
   */
  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor(0x000000, 0);

    // STEP and KiCad are Z-up.
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;

    // A "headlight" attached to the camera keeps every face readable from any angle.
    this.scene.add(new HemisphereLight(0xffffff, 0x3a3a44, 1.1));
    this.scene.add(new AmbientLight(0xffffff, 0.35));
    const headlight = new DirectionalLight(0xffffff, 1.6);
    headlight.position.set(0.6, 0.4, 1);
    this.camera.add(headlight);
    // A cool fill from the opposite side gives dark plastic (IC bodies are near
    // black) visible highlights and keeps its silhouette readable.
    const fill = new DirectionalLight(0xbfd0ff, 0.9);
    fill.position.set(-0.8, -0.3, 0.5);
    this.camera.add(fill);
    this.scene.add(this.camera);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas.parentElement ?? canvas);
    this.resize();
    this.loop();
  }

  /** Replaces the displayed model; `null` clears the scene. */
  setModel(model: StepModel | null): void {
    this.clearModel();
    if (model === null || model.meshes.length === 0) {
      this.dirty = true;
      return;
    }

    const group = new Group();
    for (const data of model.meshes) {
      const geometry = new BufferGeometry();
      geometry.setAttribute("position", new BufferAttribute(data.positions, 3));
      geometry.setAttribute("normal", new BufferAttribute(data.normals, 3));
      geometry.setIndex(new BufferAttribute(data.indices, 1));
      const translucent = data.opacity < 1;
      const material = new MeshPhongMaterial({
        // COLOUR_RGB values are sRGB; the working space is linear.
        color: new Color().setRGB(data.color[0], data.color[1], data.color[2], SRGBColorSpace),
        specular: 0x505050,
        shininess: 60,
        transparent: translucent,
        opacity: data.opacity,
        depthWrite: !translucent,
        wireframe: this.mode === "wireframe",
        // Many CAD solids share faces: a double-sided material hides tessellation gaps and open shells.
        side: DoubleSide,
      });
      group.add(new Mesh(geometry, material));
    }
    this.modelGroup = group;
    this.scene.add(group);

    this.box = new Box3().setFromObject(group);
    this.bounds = this.box.getBoundingSphere(new Sphere());
    this.rebuildGrid();
    this.applyEdges();
    this.setView("iso");
  }

  /** Switches between solid and wireframe rendering. */
  setMode(mode: ShadeMode): void {
    this.mode = mode;
    this.modelGroup?.traverse((object) => {
      if (object instanceof Mesh) (object.material as MeshPhongMaterial).wireframe = mode === "wireframe";
    });
    this.dirty = true;
  }

  /** Shows or hides the crease edges (drawn as dark lines over the surfaces). */
  setEdges(enabled: boolean): void {
    this.edgesOn = enabled;
    this.applyEdges();
  }

  /** Turns the slow turntable rotation on or off. */
  setAutoRotate(enabled: boolean): void {
    this.controls.autoRotate = enabled;
    this.controls.autoRotateSpeed = 1.5;
    this.dirty = true;
  }

  /**
   * Sets the canvas background.
   * @param color Any CSS colour accepted by three.js (`#101010`, `rgb(...)`), or
   *   `null` for a transparent canvas, so the host page shows through.
   */
  setBackground(color: string | null): void {
    if (color === null) this.renderer.setClearColor(0x000000, 0);
    else this.renderer.setClearColor(new Color(color), 1);
    this.dirty = true;
  }

  /**
   * Renders the current frame and encodes it as a PNG.
   *
   * The frame is drawn right before reading the canvas, in the same task: a
   * WebGL canvas is cleared after compositing, so reading it later gives a blank
   * image unless `preserveDrawingBuffer` (slower) is enabled.
   */
  capture(): Promise<Blob | null> {
    this.renderer.render(this.scene, this.camera);
    return new Promise((resolve) => this.canvas.toBlob((blob) => resolve(blob), "image/png"));
  }

  /** Shows or hides the ground grid. */
  setGrid(enabled: boolean): void {
    this.gridOn = enabled;
    if (this.grid) this.grid.visible = enabled;
    this.dirty = true;
  }

  /** Moves the camera to a preset, framing the whole model. */
  setView(preset: ViewPreset): void {
    if (!this.bounds) return;
    const center = this.bounds.center;
    const radius = Math.max(this.bounds.radius, 1e-3);
    const fov = (this.camera.fov * Math.PI) / 180;
    const distance = (radius / Math.sin(fov / 2)) * 1.15;
    const direction = new Vector3(...VIEW_DIRECTIONS[preset]).normalize();

    this.camera.position.copy(center).addScaledVector(direction, distance);
    this.controls.target.copy(center);
    this.camera.near = distance / 200;
    this.camera.far = distance * 200;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.dirty = true;
  }

  /** Stops the render loop and releases every GPU resource. */
  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.clearModel();
    this.renderer.dispose();
  }

  private clearModel(): void {
    for (const group of [this.modelGroup, this.edgeGroup]) {
      if (!group) continue;
      this.scene.remove(group);
      group.traverse((object) => {
        if (object instanceof Mesh || object instanceof LineSegments) {
          object.geometry.dispose();
          (object.material as { dispose(): void }).dispose();
        }
      });
    }
    if (this.grid) {
      this.scene.remove(this.grid);
      this.grid.geometry.dispose();
      (this.grid.material as { dispose(): void }).dispose();
    }
    this.modelGroup = null;
    this.edgeGroup = null;
    this.grid = null;
    this.bounds = null;
    this.box = null;
    this.dirty = true;
  }

  /** (Re)creates the grid, sized to the model and laid under it. */
  private rebuildGrid(): void {
    if (!this.box || !this.bounds) return;
    const extent = Math.max(this.bounds.radius * 5, 1);
    // Round to a power of ten times 1, 2 or 5 so the cells show round numbers.
    const magnitude = 10 ** Math.floor(Math.log10(extent));
    const size = [1, 2, 5, 10].map((m) => m * magnitude).find((value) => value >= extent) ?? extent;
    const grid = new GridHelper(size, 20, 0x4a4a4a, 0x262626);
    grid.rotation.x = Math.PI / 2; // GridHelper lies in XZ; the model's ground is XY.
    grid.position.set(this.bounds.center.x, this.bounds.center.y, this.box.min.z - this.bounds.radius * 0.002);
    grid.visible = this.gridOn;
    this.grid = grid;
    this.scene.add(grid);
  }

  /** Builds or removes the edge overlay to match `edgesOn`. */
  private applyEdges(): void {
    if (this.edgeGroup) {
      this.scene.remove(this.edgeGroup);
      this.edgeGroup.traverse((object) => {
        if (object instanceof LineSegments) {
          object.geometry.dispose();
          (object.material as { dispose(): void }).dispose();
        }
      });
      this.edgeGroup = null;
    }
    if (this.edgesOn && this.modelGroup) {
      const edges = new Group();
      const material = new LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.55 });
      this.modelGroup.traverse((object) => {
        if (object instanceof Mesh) {
          edges.add(new LineSegments(new EdgesGeometry(object.geometry, EDGE_THRESHOLD_DEGREES), material));
        }
      });
      this.edgeGroup = edges;
      this.scene.add(edges);
    }
    this.dirty = true;
  }

  private resize(): void {
    const parent = this.canvas.parentElement ?? this.canvas;
    const width = Math.max(parent.clientWidth, 1);
    const height = Math.max(parent.clientHeight, 1);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  private loop = (): void => {
    if (this.disposed) return;
    this.frame = requestAnimationFrame(this.loop);
    // `update()` returns true while the camera is still moving (drag or damping).
    const moved = this.controls.update();
    if (moved || this.dirty) {
      this.dirty = false;
      this.renderer.render(this.scene, this.camera);
    }
  };
}
