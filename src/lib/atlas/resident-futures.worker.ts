import {
  createResidentForecastSession,
  type FutureSource,
  type ResidentForecast,
} from "./resident-futures.ts";
import type { ResidentRoot } from "./resident-dag.mjs";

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
channel.onmessage = async ({ data }) => {
  if (busy) {
    channel.postMessage({ ok: false, error: "Forecast already running" });
    return;
  }
  busy = true;
  try {
    if (!session) {
      if (!data.assets) throw Error("Forecast source unavailable");
      session = await createResidentForecastSession(data.assets);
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
