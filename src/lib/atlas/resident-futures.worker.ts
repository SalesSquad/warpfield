import {
  createResidentForecastSession,
  type FutureSource,
  type ResidentForecast,
} from "./resident-futures.ts";
import type { ResidentRoot } from "./resident-dag.mjs";
import componentUrl from "./og_sim_component_candidate.wasm?url";
import { componentPin } from "./component-pin.ts";

export type ForecastRequest = {
  assets?: FutureSource;
  root: ResidentRoot;
  agent: number;
  destination: { id: string; pos: readonly number[] };
};
export type ForecastResponse =
  { ok: true; forecast: ResidentForecast } | { ok: false; error: string };
const channel = globalThis as unknown as {
  onmessage: ((event: MessageEvent<ForecastRequest>) => void) | null;
  postMessage(value: ForecastResponse): void;
};
let session: Awaited<ReturnType<typeof createResidentForecastSession>> | null = null;
let busy = false;
async function loadComponent(): Promise<ArrayBuffer | undefined> {
  // Optional forecast asset: transport failure leaves original engine.
  // Invalid bytes are never executed (source hash checked at factory).
  let r: Response;
  try {
    r = await fetch(componentUrl, { credentials: "same-origin", redirect: "error" });
  } catch {
    return undefined;
  }
  if (!r.ok || !r.body) return undefined;
  const reader = r.body.getReader(),
    out = new Uint8Array(componentPin.bytes);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > out.length) throw Error("Component asset exceeds bound");
      out.set(value, offset);
      offset += value.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (offset !== out.length) throw Error("Component asset size mismatch");
  return out.buffer;
}
channel.onmessage = async ({ data }) => {
  if (busy) {
    channel.postMessage({ ok: false, error: "Forecast already running" });
    return;
  }
  busy = true;
  try {
    if (!session) {
      if (!data.assets) throw Error("Forecast source unavailable");
      session = await createResidentForecastSession({
        ...data.assets,
        componentBytes: await loadComponent(),
      });
    } else if (data.assets) throw Error("Forecast source already bound");
    const forecast = session(data.root, data.agent, data.destination);
    channel.postMessage({ ok: true, forecast });
  } catch (error) {
    channel.postMessage({
      ok: false,
      error: error instanceof Error ? error.message : "Forecast failed",
    });
    session = null;
  } finally {
    busy = false;
  }
};
