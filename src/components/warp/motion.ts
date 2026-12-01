/** Positive yaw (pointer right) swings stars toward screen-left.
 * Positive pitchUp (pointer above center) swings stars down.
 * Positive advance brings stars toward the camera (+Z).
 * sin/cos are precomputed so the hot loop stays trig-free.
 */
export function integrate(
  x: number,
  y: number,
  z: number,
  advance: number,
  cosYaw: number,
  sinYaw: number,
  cosPitch: number,
  sinPitch: number,
  out: { x: number; y: number; z: number },
): void {
  let z1 = z + advance;
  const x1 = x * cosYaw + z1 * sinYaw;
  z1 = -x * sinYaw + z1 * cosYaw;
  const y1 = y * cosPitch + z1 * sinPitch;
  out.x = x1;
  out.y = y1;
  out.z = -y * sinPitch + z1 * cosPitch;
}

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

export function starCount(t: number): number {
  return Math.round(600 + clamp01(t) * 7400);
}

export function shapeAxis(v: number): number {
  const dead = 0.045;
  const a = Math.abs(v);
  if (a < dead) return 0;
  const u = (a - dead) / (1 - dead);
  return Math.sign(v) * Math.pow(u, 1.38);
}
