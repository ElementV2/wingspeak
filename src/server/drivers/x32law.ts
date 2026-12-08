// X32 / M32 fader and send levels are floats 0..1 on a four-segment law (1024 steps):
//   0.5 .. 1      → -10 .. +10 dB
//   0.25 .. 0.5   → -30 .. -10 dB
//   0.0625 .. 0.25 → -60 .. -30 dB
//   0 .. 0.0625   → -oo, then -90 .. -60 dB

export function x32ToDb(v: number): number {
  if (v <= 0) return -144;
  if (v >= 0.5) return v * 40 - 30;
  if (v >= 0.25) return v * 80 - 50;
  if (v >= 0.0625) return v * 160 - 70;
  return v * 480 - 90;
}

export function dbToX32(db: number): number {
  let v: number;
  if (!(db > -90)) return 0; // also NaN
  if (db < -60) v = (db + 90) / 480;
  else if (db < -30) v = (db + 70) / 160;
  else if (db < -10) v = (db + 50) / 80;
  else v = (db + 30) / 40;
  v = Math.max(0, Math.min(1, v));
  return Math.round(v * 1023) / 1023; // the console stores 1024 steps
}
