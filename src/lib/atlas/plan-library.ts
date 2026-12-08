import type { Visit } from "./authority.ts";
import { atlasPin } from "./pin.ts";

export const PLAN_LIBRARY_KEY = "warpfield.atlas.plans.v1." + atlasPin.packageId;
const MAX_PLANS = 16;
const MAX_BYTES = 32768;
type StoragePort = Pick<Storage, "getItem" | "setItem">;
const allowed = new Set(atlasPin.destinations.map((d) => d.id));
function validated(raw: unknown): Visit[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 12)
    throw Error("Invalid saved itinerary");
  return raw.map((v) => {
    if (
      !v ||
      typeof v !== "object" ||
      Object.keys(v).length !== 2 ||
      !allowed.has(v.id) ||
      !Number.isSafeInteger(v.dwell) ||
      v.dwell < 1 ||
      v.dwell > 480
    )
      throw Error("Invalid saved stop");
    return { id: v.id, dwell: v.dwell };
  });
}
function key(v: Visit[]) {
  return JSON.stringify(v);
}
/** Stores requests only: no old digest, proof, command, or authorization. */
export class PlanLibrary {
  private readonly storage: StoragePort;
  constructor(storage: StoragePort) {
    this.storage = storage;
  }
  list(): Visit[][] {
    const raw = this.storage.getItem(PLAN_LIBRARY_KEY);
    if (raw === null) return [];
    if (raw.length > MAX_BYTES) throw Error("Saved plan budget");
    const doc = JSON.parse(raw);
    if (
      !doc ||
      doc.schema !== "warpfield.atlas.plans/v1" ||
      doc.packageId !== atlasPin.packageId ||
      Object.keys(doc).length !== 3 ||
      !Array.isArray(doc.plans) ||
      doc.plans.length > MAX_PLANS
    )
      throw Error("Invalid plan library");
    const plans = doc.plans.map(validated) as Visit[][];
    if (new Set(plans.map(key)).size !== plans.length) throw Error("Duplicate saved plan");
    return plans;
  }
  private publish(plans: Visit[][]): Visit[][] {
    const raw = JSON.stringify({
      schema: "warpfield.atlas.plans/v1",
      packageId: atlasPin.packageId,
      plans,
    });
    if (raw.length > MAX_BYTES) throw Error("Saved plan budget");
    this.storage.setItem(PLAN_LIBRARY_KEY, raw);
    if (this.storage.getItem(PLAN_LIBRARY_KEY) !== raw) throw Error("Saved plan write failed");
    return this.list();
  }
  remember(visits: Visit[]): Visit[][] {
    const next = validated(visits);
    return this.publish(
      [next, ...this.list().filter((p) => key(p) !== key(next))].slice(0, MAX_PLANS),
    );
  }
  forget(visits: Visit[]): Visit[][] {
    const next = validated(visits);
    return this.publish(this.list().filter((p) => key(p) !== key(next)));
  }
  clear(): Visit[][] {
    return this.publish([]);
  }
}
