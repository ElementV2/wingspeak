// X32 / M32 (and X Air) fader and send levels are floats 0..1 on a four-segment law:
//   0.5 .. 1      → -10 .. +10 dB
//   0.25 .. 0.5   → -30 .. -10 dB
//   0.0625 .. 0.25 → -60 .. -30 dB
//   0 .. 0.0625   → -oo, then -90 .. -60 dB
// Faders store 1024 positions, sends 161 (0..160).

export function x32ToDb(v: number): number {
  if (!(v > 0)) return -144; // also NaN
  v = Math.min(1, v);
  if (v >= 0.5) return v * 40 - 30;
  if (v >= 0.25) return v * 80 - 50;
  if (v >= 0.0625) return v * 160 - 70;
  return v * 480 - 90;
}

/** Where a level sits on the law, 0..1, before the console rounds it (−∞, −90 and below, NaN: 0). */
function position(db: number): number {
  if (!(db > -90)) return 0;
  let v: number;
  if (db < -60) v = (db + 90) / 480;
  else if (db < -30) v = (db + 70) / 160;
  else if (db < -10) v = (db + 50) / 80;
  else v = (db + 30) / 40;
  return Math.max(0, Math.min(1, v));
}

/** A fader level as the console stores it (1024 positions). */
export function dbToX32(db: number): number {
  return Math.round(position(db) * 1023) / 1023;
}

/** The position, 0..160, a send level falls on: two levels on the same one are the same to the console. */
export function sendStep(db: number): number {
  return Math.round(position(db) * 160);
}

/** A send level as the console stores it (161 positions): what it reads back after the write. */
export function dbToX32Send(db: number): number {
  return sendStep(db) / 160;
}
