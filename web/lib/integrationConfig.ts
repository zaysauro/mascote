import type { ConfigField } from "./api";

/** Form-side representation: booleans stay booleans, everything else is edited as text. */
export type ConfigDraft = Record<string, string | boolean>;

export function draftFromConfig(fields: ConfigField[], config: Record<string, unknown> | null | undefined): ConfigDraft {
  const out: ConfigDraft = {};
  for (const f of fields) {
    const v = config?.[f.name];
    switch (f.type) {
      case "boolean":
        out[f.name] = v === true;
        break;
      case "string_list":
        out[f.name] = Array.isArray(v) ? v.map(String).join(", ") : typeof v === "string" ? v : "";
        break;
      case "json":
        out[f.name] = v === undefined || v === null ? "" : typeof v === "string" ? v : JSON.stringify(v, null, 2);
        break;
      default:
        out[f.name] = v === undefined || v === null ? "" : String(v);
    }
  }
  return out;
}

/**
 * Converts the draft back into a config object.
 * Keys of `base` that are not declared fields are preserved; declared fields left
 * empty (and not required) are omitted.
 */
export function configFromDraft(
  fields: ConfigField[],
  draft: ConfigDraft,
  base: Record<string, unknown> | null | undefined = {},
): { config: Record<string, unknown>; errors: Record<string, string> } {
  const config: Record<string, unknown> = { ...(base ?? {}) };
  const errors: Record<string, string> = {};
  for (const f of fields) {
    delete config[f.name];
    const raw = draft[f.name];
    if (f.type === "boolean") {
      config[f.name] = raw === true;
      continue;
    }
    const text = typeof raw === "string" ? raw.trim() : "";
    if (!text) {
      if (f.required) errors[f.name] = "Campo obrigatório.";
      continue;
    }
    switch (f.type) {
      case "integer": {
        if (!/^-?\d+$/.test(text)) errors[f.name] = "Informe um número inteiro.";
        else config[f.name] = parseInt(text, 10);
        break;
      }
      case "url": {
        try {
          const u = new URL(text);
          if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error();
          config[f.name] = text;
        } catch {
          errors[f.name] = "URL inválida (use http:// ou https://).";
        }
        break;
      }
      case "string_list": {
        const items = text.split(",").map((s) => s.trim()).filter(Boolean);
        if (!items.length && f.required) errors[f.name] = "Campo obrigatório.";
        else config[f.name] = items;
        break;
      }
      case "json": {
        try {
          config[f.name] = JSON.parse(text);
        } catch {
          errors[f.name] = "JSON inválido.";
        }
        break;
      }
      default:
        config[f.name] = text;
    }
  }
  return { config, errors };
}
