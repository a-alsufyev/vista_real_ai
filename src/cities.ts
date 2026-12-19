export const CITY_ALIASES: Record<string, string[]> = {
  Tbilisi: ["tbilisi", "tiflis", "тбилис", "тифлис", "თბილის"],
  Batumi: ["batumi", "батум", "ბათუმ"],
  Yerevan: ["yerevan", "ереван", "երևան", "երեւան"],
  Gyumri: ["gyumri", "гюмри", "գյումրի"],
  Astana: ["astana", "nur-sultan", "nur sultan", "nursultan", "астан", "нур-султан", "нурсултан", "нұр-сұлтан"],
  Almaty: ["almaty", "alma-ata", "alma ata", "almaata", "alma-at", "алмат", "алма-ат", "алма ат", "алмаат"],
};

function foldCity(value: string) {
  return value
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[‐‑‒–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeCity(city: string): string {
  if (!city) return "";
  const folded = foldCity(city);
  for (const [canonical, aliases] of Object.entries(CITY_ALIASES)) {
    if (aliases.some((alias) => folded === foldCity(alias) || folded.includes(foldCity(alias)))) {
      return canonical.toLowerCase();
    }
  }
  return folded;
}

export function canonicalCity(city?: string | null): string | null {
  if (!city) return null;
  const key = normalizeCity(city);
  return Object.keys(CITY_ALIASES).find((name) => name.toLowerCase() === key) || city;
}

export function cityMatchesText(text: string, city: string): boolean {
  const folded = foldCity(text);
  const aliases = CITY_ALIASES[city] || [city];
  return aliases.some((alias) => folded.includes(foldCity(alias)));
}
