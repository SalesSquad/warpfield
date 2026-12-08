import { forecastResident, type FutureSource, type ResidentForecast } from "./resident-futures.ts";
import type { ResidentRoot } from "./resident-dag.mjs";

export type ForecastRequest = {
  assets: FutureSource;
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
channel.onmessage = async ({ data }) => {
  try {
    const forecast = await forecastResident(data.assets, data.root, data.agent, data.destination);
    channel.postMessage({ ok: true, forecast });
  } catch (error) {
    channel.postMessage({
      ok: false,
      error: error instanceof Error ? error.message : "Forecast failed",
    });
  }
};
