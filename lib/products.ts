import "server-only";
import { db } from "@/lib/db";
import type { ProductInfo } from "@/lib/types";

// Open Food Facts: a free, open product database (no key). Its API asks each app to name itself
// in the User-Agent; this one is generic on purpose (no names or contact details of the people using it).
const OFF_URL = "https://world.openfoodfacts.org/api/v2/product/";
const OFF_FIELDS = "lang,product_name,product_name_en,generic_name,generic_name_en,brands,quantity,categories_tags";
const USER_AGENT = "OursPantry/1.0 (self-hosted household app)";

type OffProduct = {
  lang?: string;
  product_name?: string;
  product_name_en?: string;
  generic_name?: string;
  generic_name_en?: string;
  brands?: string;
  quantity?: string;
  categories_tags?: string[];
};

/**
 * Open Food Facts category tags (each product carries its whole category tree) to the pantry's
 * categories. The first rule that matches wins, so specific shelves come before broad ones:
 * milk is Dairy before it's a drink, bread is Bakery before it's a cereal.
 */
const CATEGORY_RULES: [string, RegExp][] = [
  ["Frozen", /^en:frozen-/],
  ["Dairy", /^en:(dairies|milks|cheeses|yogurts|butters|creams|dairy-desserts|eggs)$/],
  ["Meat & fish", /^en:(meats|fishes|seafood|poultries|sausages|hams|prepared-meats|fish-and-meat-and-eggs)$/],
  ["Bakery", /^en:(breads|viennoiseries|cakes|pastries|wraps|crumpets)$/],
  ["Sauces", /^en:(sauces|condiments|dressings|ketchup|mayonnaises|gravies|pestos)$/],
  ["Tins & jars", /^en:(canned-foods|jams|spreads|pickles|honeys|nut-butters)$/],
  ["Snacks", /^en:(snacks|sweet-snacks|salty-snacks|biscuits|crisps|chocolates|confectioneries|candies|cereal-bars)$/],
  ["Grains & pasta", /^en:(pastas|rices|noodles|cereal-grains|breakfast-cereals|flours|couscous|cereals-and-their-products)$/],
  ["Drinks", /^en:(beverages|waters|juices|sodas|teas|coffees|plant-based-milks|alcoholic-beverages)$/],
  ["Fruit & veg", /^en:(fruits|vegetables|fresh-vegetables|fresh-fruits|salads|potatoes|legumes|mushrooms)$/],
];

export function offCategory(tags: string[] | undefined): string | null {
  if (!tags?.length) return null;
  for (const [category, rule] of CATEGORY_RULES) if (tags.some((t) => rule.test(t))) return category;
  return null;
}

const UNIT_ALIASES: Record<string, string> = {
  g: "g", gr: "g", gram: "g", grams: "g", grammes: "g",
  kg: "kg", kilo: "kg", kilos: "kg", kilogram: "kg", kilograms: "kg",
  ml: "ml", millilitre: "ml", millilitres: "ml", milliliter: "ml", milliliters: "ml",
  cl: "cl", dl: "dl",
  l: "l", litre: "l", litres: "l", liter: "l", liters: "l", ltr: "l",
};

/**
 * The pack size on the label to the pantry's quantity and unit: "415 g" → 415 g, "1 L" → 1 l,
 * "50cl" → 500 ml, "4 x 125 g" → 4 pcs (a multipack counts down one at a time). Anything else
 * ("6 eggs", "1 pint") is left for you to fill in.
 */
export function offQuantity(label: string | undefined): { quantity: number | null; unit: string | null } {
  const none = { quantity: null, unit: null };
  if (!label) return none;
  const s = label.toLowerCase().replace(/,(?=\d)/g, ".").trim();
  const multi = s.match(/^(\d{1,3})\s*[x×]\s*\d/);
  if (multi) {
    const n = Number(multi[1]);
    return n > 1 ? { quantity: n, unit: "pcs" } : none;
  }
  const m = s.match(/^(\d+(?:\.\d+)?)\s*([a-z]+)\b/);
  if (!m) return none;
  let n = Number(m[1]);
  let unit = UNIT_ALIASES[m[2]];
  if (!unit || !Number.isFinite(n) || n <= 0) return none;
  if (unit === "cl") [n, unit] = [n * 10, "ml"];
  if (unit === "dl") [n, unit] = [n * 100, "ml"];
  return { quantity: Number(n.toFixed(2)), unit };
}

/** "SEMI SKIMMED MILK" → "Semi Skimmed Milk"; anything with lower case is left as written. */
const unshout = (s: string) => (/[a-z]/.test(s) || !/[A-Z]{2}/.test(s) ? s : s.toLowerCase().replace(/(^|[\s(/-])(\p{L})/gu, (_, b, c) => b + c.toUpperCase()));
const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
// A maker's legal name ("H J Heinz Foods UK Ltd", "COCA-COLA SERVICES SA/NV") isn't a brand to show.
const COMPANY = /\b(ltd|limited|plc|inc|llc|gmbh|ag|s\.?a\.?|sa\/nv|n\.?v\.?|b\.?v\.?|services|group|holdings)\b\.?/i;

/**
 * The product's name in English where Open Food Facts has one, with the brand in front when the
 * name doesn't already say it: "Tesco" + "Semi skimmed milk" → "Tesco Semi Skimmed Milk".
 */
export function offName(p: OffProduct): string | null {
  const clean = (s: string | undefined) => unshout(s?.replace(/\s+/g, " ").trim() || "");
  // The main name is in the pack's own language; English packs' is the better one.
  const main = p.lang === "en" ? clean(p.product_name) || clean(p.product_name_en) : clean(p.product_name_en) || clean(p.product_name);
  const name = main || clean(p.generic_name_en) || clean(p.generic_name);
  if (!name) return null;
  const brand = (p.brands ?? "")
    .split(",")
    .map(clean)
    .find((b) => b && !COMPANY.test(b));
  const full = brand && !squash(name).includes(squash(brand)) ? `${brand} ${name}` : name;
  return full.slice(0, 120);
}

/** The product as Open Food Facts knows it; null when it isn't there. Throws when the service can't be reached. */
async function fromOpenFoodFacts(barcode: string): Promise<Omit<ProductInfo, "source" | "location"> | null> {
  const res = await fetch(`${OFF_URL}${barcode}.json?fields=${OFF_FIELDS}`, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    signal: AbortSignal.timeout(6000),
    cache: "no-store",
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Open Food Facts answered ${res.status}`);
  const json = (await res.json()) as { status?: number; product?: OffProduct };
  if (json.status !== 1 || !json.product) return null;
  const name = offName(json.product);
  if (!name) return null;
  return { barcode, name, category: offCategory(json.product.categories_tags), ...offQuantity(json.product.quantity) };
}

export type Lookup = { found: true; product: ProductInfo } | { found: false; offline?: boolean };

/** What a barcode is: how you saved it before, else Open Food Facts (kept for next time). */
export async function lookupProduct(spaceId: string, barcode: string): Promise<Lookup> {
  const pool = db();
  const { rows } = await pool.query(
    `select barcode, name, category, quantity, unit, location, source, updated_at < now() - interval '30 days' as stale
     from products where space_id = $1 and barcode = $2`,
    [spaceId, barcode],
  );
  const saved = rows[0];
  const asInfo = (r: Record<string, unknown>): ProductInfo => ({
    barcode,
    name: r.name as string,
    category: (r.category as string | null) ?? null,
    quantity: r.quantity === null || r.quantity === undefined ? null : Number(r.quantity),
    unit: (r.unit as string | null) ?? null,
    location: r.source === "mine" ? ((r.location as string | null) ?? null) : null,
    source: r.source as ProductInfo["source"],
  });
  // Yours is kept as it is; an Open Food Facts copy is checked again once a month (its data improves).
  if (saved && (saved.source === "mine" || !saved.stale)) return { found: true, product: asInfo(saved) };

  let off;
  try {
    off = await fromOpenFoodFacts(barcode);
  } catch (e) {
    console.error(JSON.stringify({ level: "warn", msg: "product lookup failed", error: (e as Error).message }));
    return saved ? { found: true, product: asInfo(saved) } : { found: false, offline: true };
  }
  if (!off) return saved ? { found: true, product: asInfo(saved) } : { found: false };
  // Never over a product saved here in the meantime.
  await pool.query(
    `insert into products (space_id, barcode, name, category, quantity, unit, source) values ($1, $2, $3, $4, $5, $6, 'off')
     on conflict (space_id, barcode) do update set
       name = excluded.name, category = excluded.category, quantity = excluded.quantity, unit = excluded.unit, updated_at = now()
     where products.source = 'off'`,
    [spaceId, barcode, off.name, off.category, off.quantity, off.unit],
  );
  return { found: true, product: { ...off, location: null, source: "off" } };
}
