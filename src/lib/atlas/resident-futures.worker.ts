import {
  createPreparedResidentForecastSession,
  prepareResidentExecution,
  type PreparedResidentExecution,
  type FutureSource,
  type ResidentForecast,
} from "./resident-futures.ts";
import type { ResidentRoot } from "./resident-dag.mjs";
import componentUrl from "./og_sim_component_candidate.wasm?url";
import { componentPin } from "./component-pin.ts";
import {
  createPreparedSurveyForecastSession,
  type SurveyInput,
  type SurveyForecast,
} from "./survey-futures.ts";

export type ForecastRequest = { assets?: FutureSource } & (
  | {
      kind: "resident";
      adaptive?: boolean;
      root: ResidentRoot;
      agent: number;
      destination: { id: string; pos: readonly number[] };
    }
  | { kind: "survey"; input: SurveyInput }
);
export type ForecastResponse =
  | { ok: true; kind: "resident"; forecast: ResidentForecast }
  | { ok: true; kind: "survey"; forecast: SurveyForecast }
  | { ok: false; error: string };
const channel = globalThis as unknown as {
  onmessage: ((event: MessageEvent<ForecastRequest>) => void) | null;
  postMessage(value: ForecastResponse): void;
};
let session: Awaited<ReturnType<typeof createPreparedResidentForecastSession>> | null = null;
let sessionAdaptive = false;
let surveySession: Awaited<ReturnType<typeof createPreparedSurveyForecastSession>> | null = null;
let busy = false;
let source: PreparedResidentExecution | null = null;
async function loadComponent(): Promise<ArrayBuffer | undefined> {
  // Optional forecast asset: transport failure leaves original engine.
  // Invalid bytes are never executed (source hash checked at factory).
  let r: Response;
  try {
    r = await fetch(componentUrl, {
      credentials: "same-origin",
      redirect: "error",
    });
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
    if (!source) {
      if (!data.assets) throw Error("Forecast source unavailable");
      source = await prepareResidentExecution({
        ...data.assets,
        componentBytes: await loadComponent(),
      });
    } else if (data.assets) throw Error("Forecast source already bound");
    if (data.kind === "survey") {
      surveySession ??= createPreparedSurveyForecastSession(source, { reportMemory: true });
      const forecast = await surveySession(data.input);
      channel.postMessage({ ok: true, kind: "survey", forecast });
    } else if (data.kind === "resident") {
      const adaptive = data.adaptive === true;
      if (!session || sessionAdaptive !== adaptive) {
        session = null;
        session = await createPreparedResidentForecastSession(source, { adaptive });
        sessionAdaptive = adaptive;
      }
      channel.postMessage({
        ok: true,
        kind: "resident",
        forecast: session(data.root, data.agent, data.destination),
      });
    } else throw Error("Unknown forecast request");
  } catch (error) {
    channel.postMessage({
      ok: false,
      error: error instanceof Error ? error.message : "Forecast failed",
    });
    session = null;
    surveySession = null;
    source = null;
  } finally {
    busy = false;
  }
};
