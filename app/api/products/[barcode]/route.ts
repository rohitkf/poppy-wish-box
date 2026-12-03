import type { NextRequest } from "next/server";
import { isBarcode } from "@/lib/barcode";
import { isTransientDbError } from "@/lib/db";
import { lookupProduct } from "@/lib/products";
import { isUnlocked, unauthorized } from "@/lib/session";
import { currentSpaceId, noSpace } from "@/lib/space";

export const dynamic = "force-dynamic";

/**
 * What a scanned barcode is, to fill in the pantry form:
 *   200 { found: true, product }        how you saved it before, or Open Food Facts
 *   404 { found: false }                nobody knows it yet (you type it in; it's remembered)
 *   503 { found: false, offline: true } Open Food Facts or the database can't be reached right now
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ barcode: string }> }) {
  if (!(await isUnlocked(req))) return unauthorized();
  const { barcode } = await ctx.params;
  if (!isBarcode(barcode)) return Response.json({ error: "That isn't a product barcode." }, { status: 400 });
  try {
    const spaceId = await currentSpaceId();
    if (!spaceId) return noSpace();
    const result = await lookupProduct(spaceId, barcode);
    const status = result.found ? 200 : result.offline ? 503 : 404;
    return Response.json(result, { status, headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (isTransientDbError(e)) return Response.json({ found: false, offline: true }, { status: 503 });
    console.error(e);
    return Response.json({ error: "Couldn't look that up." }, { status: 500 });
  }
}
