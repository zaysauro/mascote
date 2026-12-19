import type { Branding } from "./api";

export const DEFAULT_PRODUCT_NAME = "Mascote";
const DEFAULT_PRIMARY = "#6366f1";
const DEFAULT_ACCENT = "#22d3ee";

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

export function isHexColor(v: string | null | undefined): v is string {
  return !!v && HEX.test(v);
}

function toRgb(hex: string): [number, number, number] {
  let h = hex.slice(1);
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}

/** Black or white text, whichever reads better on the given background. */
export function readableOn(hex: string): string {
  const [r, g, b] = toRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.45 ? "#09090b" : "#ffffff";
}

/** Apply tenant branding to CSS variables at runtime (white label). */
export function applyBranding(b: Partial<Branding> | null | undefined) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const primary = isHexColor(b?.primary_color) ? b!.primary_color! : DEFAULT_PRIMARY;
  const accent = isHexColor(b?.accent_color) ? b!.accent_color! : DEFAULT_ACCENT;
  root.style.setProperty("--brand", primary);
  root.style.setProperty("--brand-fg", readableOn(primary));
  root.style.setProperty("--brand-accent", accent);
  root.dataset.theme = b?.theme === "light" ? "light" : "dark";
  document.title = b?.assistant_name || DEFAULT_PRODUCT_NAME;
}

/** Only allow http(s) or root-relative logo URLs. */
export function safeLogoUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (url.startsWith("/") && !url.startsWith("//")) return url;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}
