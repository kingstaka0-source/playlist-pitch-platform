const ALIASES: Record<string, string> = {
  "holiday": "holiday",
  "holidays": "holiday",
  "holiday music": "holiday",
  "christmas": "holiday",
  "christmas music": "holiday",
  "christmas songs": "holiday",
  "xmas": "holiday",
  "x-mas": "holiday",
  "seasonal": "holiday",
  "seasonal music": "holiday",
  "kerst": "holiday",
  "kerstmuziek": "holiday",
  "r&b": "rnb", "r and b": "rnb", "rhythm and blues": "rnb",
  "hip hop": "hiphop", "hip-hop": "hiphop", "hiphop": "hiphop",
  "neo soul": "neo-soul", "neo-soul": "neo-soul",
  "boom bap": "boom-bap", "boom-bap": "boom-bap",
  "indie pop": "indie-pop", "indie-pop": "indie-pop",
  "lo-fi": "lofi", "lo fi": "lofi", "dnb": "drum and bass",
  "drum & bass": "drum and bass", "d&b": "drum and bass",
};

export function normalizeGenre(value: string): string {
  const key = value.toLowerCase().trim().replace(/\s+/g, " ");
  return Object.prototype.hasOwnProperty.call(ALIASES, key) ? ALIASES[key] : key;
}

export function parseTrackGenres(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > 10) return null;
  if (value.some((item) => typeof item !== "string" || !item.trim() || item.trim().length > 48)) return null;
  return [...new Set(value.map(normalizeGenre))];
}

export function hasMatchableAudioFeatures(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const f = value as Record<string, unknown>;
  return ["danceability", "energy", "valence", "tempo"].every(
    (key) => typeof f[key] === "number" && Number.isFinite(f[key] as number)
  );
}
