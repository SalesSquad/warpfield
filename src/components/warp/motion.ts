/** Camera-space flight step. Yaw/pitch are ship rotations this frame.
 * Positive yaw (pointer to the right) swings stars toward screen-left.
 * Positive pitchUp (pointer above center) swings stars toward screen-down.
 * Positive advance brings stars toward the camera (+Z).
 * sin/cos are precomputed so the hot loop stays allocation- and trig-free.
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
  const z2 = -y * sinPitch + z1 * cosPitch;
  out.x = x1;
  out.y = y1;
  out.z = z2;
}

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

/** Density slider 0..1 → star count. */
export function starCount(t: number): number {
  const min = 600;
  const max = 8000;
  return Math.round(min + clamp01(t) * (max - min));
}

/** Deadzone plus a gentle curve so the center stays precise. */
export function shapeAxis(v: number): number {
  const dead = 0.045;
  const a = Math.abs(v);
  if (a < dead) return 0;
  const s = Math.sign(v);
  const u = (a - dead) / (1 - dead);
  return s * Math.pow(u, 1.38);
}
