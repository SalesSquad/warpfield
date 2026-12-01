export type TypedPrediction = {
  schema: "warpfield.v5.plan.v1";
  kind: "nav" | "mission" | "log";
  actions: number[];
  confidence?: number[];
  count?: number;
  backend: string;
};
export function composeTyped(
  prompt: string,
  classify: (text: string) => { id: number; confidence: number },
): TypedPrediction;
export class AtomPlanner {
  constructor(artifact: unknown);
  classify(text: string): { id: number; confidence: number };
  predict(prompt: string): TypedPrediction;
}
