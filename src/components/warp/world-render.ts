import {
  Group,
  Mesh,
  MeshBasicMaterial,
  OctahedronGeometry,
  IcosahedronGeometry,
  TorusGeometry,
  SphereGeometry,
  Scene,
} from "three";
import type { AuthorityPose } from "@/lib/authority/runtime";
import type { SceneView, SceneObject } from "@/lib/world/program";
export class WorldRender {
  readonly scene = new Scene();
  private meshes = new Map<number, Group>();
  private signature = "";
  private build(o: SceneObject) {
    const g = new Group();
    const color =
      o.kind === "gate"
        ? 0x9fe5ff
        : o.kind === "station"
          ? 0xfacb86
          : o.kind === "beacon"
            ? 0xeaffd1
            : 0x9a8d91;
    const r = o.radius / 1024;
    if (o.kind === "asteroid" || o.kind === "moving-asteroid") {
      const geo = new IcosahedronGeometry(r, 1);
      const body = new Mesh(geo, new MeshBasicMaterial({ color: 0x40394b }));
      const outline = new Mesh(
        new IcosahedronGeometry(r * 1.005, 1),
        new MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: 0.48 }),
      );
      g.add(body, outline);
    } else {
      const body = new Mesh(
        new OctahedronGeometry(r * 0.55, 0),
        new MeshBasicMaterial({ color, wireframe: true }),
      );
      const ring = new Mesh(
        new TorusGeometry(r, o.kind === "gate" ? r * 0.055 : r * 0.025, 8, 48),
        new MeshBasicMaterial({ color, transparent: true, opacity: 0.86 }),
      );
      const ring2 = new Mesh(
        new TorusGeometry(r * 0.84, r * 0.018, 6, 40),
        new MeshBasicMaterial({ color, transparent: true, opacity: 0.4 }),
      );
      ring2.rotation.x = Math.PI * 0.5;
      g.add(body, ring, ring2);
      const core = new Mesh(new SphereGeometry(r * 0.12, 8, 6), new MeshBasicMaterial({ color }));
      g.add(core);
    }
    return g;
  }
  update(view: SceneView | null, p: AuthorityPose) {
    const signature = view ? JSON.stringify(view.config) : "";
    if (signature !== this.signature) {
      this.dispose();
      this.signature = signature;
      for (const o of view?.objects ?? []) {
        const g = this.build(o);
        this.meshes.set(o.id, g);
        this.scene.add(g);
      }
    }
    if (!view) return;
    const h = p.heading,
      v = p.pitch,
      cos = Math.cos(h),
      sin = Math.sin(h),
      cp = Math.cos(v),
      sp = Math.sin(v);
    for (const o of view.objects) {
      const g = this.meshes.get(o.id);
      if (!g) continue;
      const [x, y, z] = o.position.map((n, i) => (n - p.position[i]) / 1024);
      const side = x * cos + z * sin,
        lift = -x * sin * sp + y * cp + z * cos * sp,
        forward = x * sin * cp + y * sp - z * cos * cp;
      g.position.set(side, lift, -forward);
      g.visible = forward > -o.radius / 1024 && forward < 620;
      g.rotation.z = view.tick * 0.004 + o.id * 0.5;
    }
  }
  dispose() {
    for (const g of this.meshes.values()) {
      this.scene.remove(g);
      g.traverse((o) => {
        if (o instanceof Mesh) {
          o.geometry.dispose();
          const m = Array.isArray(o.material) ? o.material : [o.material];
          m.forEach((x) => x.dispose());
        }
      });
    }
    this.meshes.clear();
    this.signature = "";
  }
}
