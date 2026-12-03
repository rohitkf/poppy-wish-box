// Black-box tests against a running build, with Node's built-in test runner:
//   APP_PIN=135790 SESSION_SECRET=<32+ characters> TRUSTED_IP_HEADER=x-real-ip npm start
//     (needs DATABASE_URL; run `npm run setup` first)
//   BASE_URL=http://localhost:3000 APP_PIN=135790 npm test
// CI runs them against `next start` and against the Docker image, each on a fresh database.
// The last test pauses unlocking for everyone for 15 minutes, so a rerun needs a fresh
// database (or `delete from unlock_attempts`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const PIN = process.env.APP_PIN;
if (!PIN) throw new Error("Set APP_PIN to the code the server under test uses");
const WRONG = PIN === "000000" ? "111111" : "000000";

// Every test unlocks from its own client IP, so lockouts never leak between tests.
let ips = 0;
const freshIp = () => `10.200.${Math.floor(ips / 250)}.${(ips++ % 250) + 1}`;

const request = (path, { method = "GET", body, cookie, ip } = {}) =>
  fetch(BASE + path, {
    method,
    redirect: "manual",
    headers: {
      ...(body !== undefined && { "content-type": "application/json" }),
      ...(cookie && { cookie }),
      ...(ip && { "x-real-ip": ip }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const tryCode = (code, ip) => request("/api/unlock", { method: "POST", body: { code }, ip });

async function unlock() {
  const res = await tryCode(PIN, freshIp());
  assert.equal(res.status, 200);
  const cookie = res.headers.getSetCookie().find((c) => c.startsWith("ours_session="));
  assert.ok(cookie, "sets the session cookie");
  return cookie.split(";")[0];
}

const mutate = async (cookie, m) => {
  const res = await request("/api/mutate", { method: "POST", body: m, cookie });
  assert.equal(res.status, 200, `${m.op} → ${res.status}`);
  return (await res.json()).row;
};

test("liveness and readiness checks answer without signing in", async () => {
  const live = await request("/api/health");
  assert.equal(live.status, 200);
  assert.equal(typeof (await live.json()).uptime, "number");
  const ready = await request("/api/health/ready");
  assert.equal(ready.status, 200);
  assert.equal((await ready.json()).ok, true);
});

test("pages send security headers", async () => {
  const res = await request("/unlock");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("x-frame-options"), "DENY");
});

test("everything is locked without the cookie", async () => {
  const home = await request("/");
  assert.equal(home.status, 307);
  assert.equal(new URL(home.headers.get("location"), BASE).pathname, "/unlock");
  assert.equal((await request("/unlock")).status, 200);
  assert.equal((await request("/api/data")).status, 401);
  assert.equal((await request("/api/events")).status, 401);
  assert.equal((await request("/api/mutate", { method: "POST", body: { op: "space.update", patch: {} } })).status, 401);
  assert.equal((await request("/api/presence", { method: "POST", body: { deviceId: "d" } })).status, 401);
  assert.equal((await request(`/api/photos/${randomUUID()}`)).status, 401);
});

test("the unlock form only accepts digits and reports tries left", async () => {
  const ip = freshIp();
  const letters = await tryCode("abc", ip);
  assert.equal(letters.status, 400);
  const wrong = await tryCode(WRONG, ip);
  assert.equal(wrong.status, 401);
  const body = await wrong.json();
  assert.match(body.error, /4 tries left/);
  assert.equal(body.length, PIN.length);
});

test("the right code sets a long-lived, httpOnly cookie", async () => {
  const res = await tryCode(PIN, freshIp());
  assert.equal(res.status, 200);
  const cookie = res.headers.getSetCookie().find((c) => c.startsWith("ours_session="));
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Lax/i);
  assert.match(cookie, /Max-Age=5184000/);
});

test("an unlocked device can read and change the space", async () => {
  const cookie = await unlock();
  assert.equal((await request("/", { cookie })).status, 200);
  assert.equal((await request("/unlock", { cookie })).status, 307);

  const data = await (await request("/api/data", { cookie })).json();
  assert.ok(data.space.id);
  assert.ok(Array.isArray(data.lists) && data.lists.length > 0, "starter lists exist");

  const listId = randomUUID();
  const itemId = randomUUID();
  await mutate(cookie, { op: "list.create", list: { id: listId, name: "CI list", emoji: "icon:star", color: "sky", position: 99 } });
  const item = await mutate(cookie, { op: "item.create", item: { id: itemId, list_id: listId, title: "CI item" }, actor: "CI" });
  assert.equal(item.title, "CI item");
  const updated = await mutate(cookie, { op: "item.update", id: itemId, patch: { status: "done", custom: { mood: "cosy" } }, actor: "CI" });
  assert.equal(updated.status, "done");
  assert.ok(updated.done_at);
  assert.deepEqual(updated.custom, { mood: "cosy" });

  const after = await (await request("/api/data", { cookie })).json();
  assert.ok(after.items.some((i) => i.id === itemId));
  await mutate(cookie, { op: "list.delete", id: listId });
  const gone = await (await request("/api/data", { cookie })).json();
  assert.ok(!gone.items.some((i) => i.id === itemId), "deleting a list deletes its items");
});

test("oversized, non-JSON and oversized-photo requests are refused before they're read", async () => {
  const cookie = await unlock();
  const big = await request("/api/mutate", { method: "POST", cookie, body: { op: "space.update", patch: { name: "x".repeat(300_000) } } });
  assert.equal(big.status, 413);
  const plain = await fetch(`${BASE}/api/mutate`, { method: "POST", headers: { cookie, "content-type": "text/plain" }, body: "{}" });
  assert.equal(plain.status, 415);
  const form = new FormData();
  form.set("file", new Blob([new Uint8Array(5 * 1024 * 1024)], { type: "image/jpeg" }), "big.jpg");
  const photo = await fetch(`${BASE}/api/photos`, { method: "POST", headers: { cookie }, body: form });
  assert.equal(photo.status, 413);

  // The same without a Content-Length (a chunked upload) is cut off while it streams, and the
  // connection is closed (the client may see that before the 413). The next request still works.
  const multipart = new Response(form);
  const chunked = await fetch(`${BASE}/api/photos`, {
    method: "POST",
    headers: { cookie, "content-type": multipart.headers.get("content-type") },
    body: multipart.body,
    duplex: "half",
  }).then(
    (r) => r.status,
    () => "closed",
  );
  assert.ok(chunked === 413 || chunked === "closed", `chunked upload → ${chunked}`);
  assert.equal((await request("/api/health")).status, 200);

  // A small chunked upload is still read: it gets as far as checking the item.
  const small = new FormData();
  small.set("file", new Blob([new Uint8Array(1000)], { type: "image/jpeg" }), "small.jpg");
  small.set("id", randomUUID());
  small.set("itemId", randomUUID());
  const smallBody = new Response(small);
  const missing = await fetch(`${BASE}/api/photos`, {
    method: "POST",
    headers: { cookie, "content-type": smallBody.headers.get("content-type") },
    body: smallBody.body,
    duplex: "half",
  });
  assert.equal(missing.status, 404);
});

test("a tampered cookie is refused and locking clears the cookie", async () => {
  const cookie = await unlock();
  assert.equal((await request("/api/data", { cookie: `${cookie}x` })).status, 401);
  const res = await request("/api/lock", { method: "POST", cookie });
  const cleared = res.headers.getSetCookie().find((c) => c.startsWith("ours_session="));
  assert.match(cleared, /Max-Age=0/);
});

test("five wrong tries pause entry, even for the right code", async () => {
  const ip = freshIp();
  for (let i = 1; i <= 4; i++) assert.equal((await tryCode(WRONG, ip)).status, 401);
  assert.equal((await tryCode(WRONG, ip)).status, 429);
  assert.equal((await tryCode(PIN, ip)).status, 429);
});

test("a burst of parallel guesses can't get past five tries", async () => {
  const ip = freshIp();
  const statuses = await Promise.all(
    Array.from({ length: 40 }, (_, i) => tryCode(i === 25 ? PIN : WRONG, ip).then((r) => r.status)),
  );
  const compared = statuses.filter((s) => s === 401 || s === 200).length;
  assert.ok(compared <= 5, `${compared} codes were compared`);
  assert.ok(statuses.filter((s) => s === 429).length >= 35);
});

test("live sync reports the build and streams changes", async () => {
  const cookie = await unlock();
  const lists = (await (await request("/api/data", { cookie })).json()).lists;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(`${BASE}/api/events`, { headers: { cookie }, signal: controller.signal });
    assert.equal(res.status, 200);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    const until = async (pattern) => {
      while (!pattern.test(text)) {
        const { value, done } = await reader.read();
        if (done) throw new Error("stream ended early");
        text += value;
      }
    };
    await until(/event: ready\ndata: (.*)\n/);
    const ready = JSON.parse(text.match(/event: ready\ndata: (.*)\n/)[1]);
    assert.equal(typeof ready.build, "string");

    const itemId = randomUUID();
    await mutate(cookie, { op: "item.create", item: { id: itemId, list_id: lists[0].id, title: "Live item" }, actor: "CI" });
    await until(new RegExp(itemId));
    await mutate(cookie, { op: "item.delete", id: itemId });
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
});

test("pantry items can be added, changed, used up and removed", async () => {
  const cookie = await unlock();
  const before = await (await request("/api/data", { cookie })).json();
  assert.deepEqual(before.space.pantry_locations, ["Fridge", "Freezer", "Pantry"]);
  assert.equal(before.space.expiry_warn_days, 3);
  assert.ok(Array.isArray(before.pantry));

  const id = randomUUID();
  const created = await mutate(cookie, {
    op: "pantry.create",
    item: { id, name: "Greek yoghurt", location: "Fridge", category: "Dairy", quantity: 2, unit: "pots", expires_on: "2030-01-05" },
    actor: "CI",
  });
  assert.equal(created.name, "Greek yoghurt");
  assert.equal(created.quantity, 2);
  assert.equal(created.added_by, "CI");
  const used = await mutate(cookie, { op: "pantry.update", id, patch: { quantity: 1, opened_on: "2030-01-01" }, actor: "CI" });
  assert.equal(used.quantity, 1);
  assert.equal(used.opened_on.slice(0, 10), "2030-01-01");

  // Into the freezer: the pack's date is kept, the warning date becomes "use frozen by".
  const frozen = await mutate(cookie, {
    op: "pantry.update",
    id,
    patch: { location: "Freezer", package_expires_on: "2030-01-05", frozen_on: "2030-01-03", expires_on: "2030-04-03" },
    actor: "CI",
  });
  assert.equal(frozen.package_expires_on, "2030-01-05");
  assert.equal(frozen.frozen_on, "2030-01-03");
  assert.equal(frozen.expires_on, "2030-04-03");
  const thawed = await mutate(cookie, { op: "pantry.update", id, patch: { location: "Fridge", defrosted_on: "2030-02-01", expires_on: "2030-02-02" }, actor: "CI" });
  assert.equal(thawed.defrosted_on, "2030-02-01");
  assert.equal(thawed.package_expires_on, "2030-01-05");
  const badFrozen = await request("/api/mutate", { method: "POST", cookie, body: { op: "pantry.update", id, patch: { frozen_on: "yesterday" } } });
  assert.equal(badFrozen.status, 400);

  const bad = await request("/api/mutate", { method: "POST", cookie, body: { op: "pantry.update", id, patch: { expires_on: "next week" } } });
  assert.equal(bad.status, 400);
  const noName = await request("/api/mutate", { method: "POST", cookie, body: { op: "pantry.create", item: { id: randomUUID(), name: " " } } });
  assert.equal(noName.status, 400);

  await mutate(cookie, { op: "space.update", patch: { pantry_locations: ["Fridge", "Garage fridge"], expiry_warn_days: 5 } });
  const after = await (await request("/api/data", { cookie })).json();
  assert.deepEqual(after.space.pantry_locations, ["Fridge", "Garage fridge"]);
  assert.equal(after.space.expiry_warn_days, 5);
  assert.ok(after.pantry.some((p) => p.id === id));

  await mutate(cookie, { op: "pantry.delete", id });
  const gone = await (await request("/api/data", { cookie })).json();
  assert.ok(!gone.pantry.some((p) => p.id === id));
});

test("scanned barcodes: looked up behind the cookie, and remembered the way you saved them", async () => {
  // In-store codes (prefix 2): valid check digits, but never in Open Food Facts.
  const BEANS = "2900000000018";
  const SOUP = "2900000000025";
  assert.equal((await request(`/api/products/${BEANS}`)).status, 401);
  const cookie = await unlock();
  assert.equal((await request("/api/products/12345", { cookie })).status, 400, "too short");
  assert.equal((await request("/api/products/2900000000019", { cookie })).status, 400, "wrong check digit");

  // Not saved here yet: asks Open Food Facts, whose answer this test can't know in advance.
  const first = await request(`/api/products/${SOUP}`, { cookie });
  assert.ok([200, 404, 503].includes(first.status), `found, unknown or offline, got ${first.status}`);
  const firstBody = await first.json();
  assert.equal(firstBody.found, first.status === 200);
  if (firstBody.found) assert.equal(firstBody.product.source, "off");

  const badCode = await request("/api/mutate", { method: "POST", cookie, body: { op: "pantry.create", item: { id: randomUUID(), name: "X", barcode: "123" } } });
  assert.equal(badCode.status, 400);

  // A weight is the pack size, so it's remembered; how many you bought isn't.
  const id = randomUUID();
  const created = await mutate(cookie, {
    op: "pantry.create",
    item: { id, name: "Our beans", location: "Pantry", category: "Tins & jars", quantity: 415, unit: "g", barcode: BEANS },
    actor: "CI",
  });
  assert.equal(created.barcode, BEANS);
  let res = await request(`/api/products/${BEANS}`, { cookie });
  assert.equal(res.status, 200);
  let { product } = await res.json();
  assert.deepEqual(product, { barcode: BEANS, name: "Our beans", category: "Tins & jars", quantity: 415, unit: "g", location: "Pantry", source: "mine" });

  await mutate(cookie, { op: "pantry.create", item: { id: randomUUID(), name: "Our beans", location: "Pantry", quantity: 3, unit: "tins", barcode: BEANS }, actor: "CI" });
  ({ product } = await (await request(`/api/products/${BEANS}`, { cookie })).json());
  assert.equal(product.quantity, null);
  assert.equal(product.unit, "tins");

  // Renaming the item renames the product; using some up doesn't change it.
  await mutate(cookie, { op: "pantry.update", id, patch: { name: "Baked beans", category: "Tins & jars" }, actor: "CI" });
  await mutate(cookie, { op: "pantry.update", id, patch: { quantity: 200 }, actor: "CI" });
  ({ product } = await (await request(`/api/products/${BEANS}`, { cookie })).json());
  assert.equal(product.name, "Baked beans");

  const data = await (await request("/api/data", { cookie })).json();
  assert.equal(data.pantry.find((p) => p.id === id).barcode, BEANS);
});

test("expiry reminders: subscribing needs the cookie and a real push service, and the daily run is safe", async () => {
  assert.equal((await request("/api/push")).status, 401);
  const cookie = await unlock();
  const key = await (await request("/api/push", { cookie })).json();
  assert.match(key.publicKey, /^[A-Za-z0-9_-]{80,}$/);
  const evil = await request("/api/push", {
    method: "POST",
    cookie,
    body: { action: "subscribe", subscription: { endpoint: "https://attacker.example/collect", keys: { p256dh: "x", auth: "y" } } },
  });
  assert.equal(evil.status, 400, "only browser push services are accepted");
  const cron = await request("/api/cron/expiry");
  assert.equal(cron.status, 200);
  assert.deepEqual(Object.keys(await cron.json()).sort(), ["ok", "sent"]);
});

test("calendar events can be added, changed and deleted, and old ones are cleaned up", async () => {
  assert.equal((await request("/api/holidays")).status, 401);
  const cookie = await unlock();
  const before = await (await request("/api/data", { cookie })).json();
  assert.ok(Array.isArray(before.events));

  const id = randomUUID();
  const created = await mutate(cookie, {
    op: "event.create",
    event: { id, title: "Driving test", kind: "test", color: "#E8803A", start_date: "2031-03-04", end_date: "2031-03-04", start_time: "09:30", end_time: "10:30", who: ["CI"], remind_days: 1 },
    actor: "CI",
  });
  assert.equal(created.title, "Driving test");
  assert.equal(created.color, "#e8803a");
  assert.equal(created.start_date, "2031-03-04");
  assert.equal(created.start_time, "09:30");
  assert.deepEqual(created.who, ["CI"]);
  assert.equal(created.repeat, "none");

  const moved = await mutate(cookie, { op: "event.update", id, patch: { start_date: "2031-03-05", end_date: "2031-03-07", start_time: null, end_time: null, repeat: "yearly", skip_dates: ["2032-03-05"] }, actor: "CI" });
  assert.equal(moved.end_date, "2031-03-07");
  assert.equal(moved.start_time, null);
  assert.deepEqual(moved.skip_dates, ["2032-03-05"]);

  const refuse = async (body) => assert.equal((await request("/api/mutate", { method: "POST", cookie, body })).status, 400, JSON.stringify(body));
  await refuse({ op: "event.update", id, patch: { end_date: "2031-03-01" } }); // before the start
  await refuse({ op: "event.update", id, patch: { start_date: "2031-02-30" } });
  await refuse({ op: "event.update", id, patch: { color: "red" } });
  await refuse({ op: "event.update", id, patch: { start_time: "25:00" } });
  await refuse({ op: "event.update", id, patch: { repeat: "daily" } });
  await refuse({ op: "event.create", event: { id: randomUUID(), title: "No dates" } });
  await refuse({ op: "event.create", event: { id: randomUUID(), title: "Backwards", start_date: "2031-01-02", end_date: "2031-01-01" } });

  // Over for more than 90 days: deleted by the daily run. Repeating for ever: kept.
  const old = randomUUID();
  const forever = randomUUID();
  await mutate(cookie, { op: "event.create", event: { id: old, title: "Old trip", start_date: "2020-01-01", end_date: "2020-01-05" } });
  await mutate(cookie, { op: "event.create", event: { id: forever, title: "Birthday", start_date: "2000-06-01", end_date: "2000-06-01", repeat: "yearly" } });
  const cron = await request("/api/cron/expiry");
  assert.equal(cron.status, 200);
  const after = await (await request("/api/data", { cookie })).json();
  assert.ok(!after.events.some((e) => e.id === old), "an event that ended long ago is deleted");
  assert.ok(after.events.some((e) => e.id === forever), "a yearly event with no end is kept");
  assert.ok(after.events.some((e) => e.id === id));

  const hol = await request("/api/holidays", { cookie });
  assert.equal(hol.status, 200);
  const body = await hol.json();
  assert.ok(Array.isArray(body.years) && Array.isArray(body.holidays));

  await mutate(cookie, { op: "event.delete", id });
  await mutate(cookie, { op: "event.delete", id: forever });
  const gone = await (await request("/api/data", { cookie })).json();
  assert.ok(!gone.events.some((e) => e.id === id || e.id === forever));
});

// Keep this last: it pauses unlocking for everyone.
test("a burst of wrong codes from many networks can't get past the limit for everyone", async () => {
  const cookie = await unlock();
  const replies = await Promise.all(
    Array.from({ length: 90 }, () => tryCode(WRONG, freshIp()).then(async (r) => ({ status: r.status, body: await r.json() }))),
  );
  const compared = replies.filter((r) => r.status === 401).length;
  assert.ok(compared <= 30, `${compared} codes were compared`);
  assert.ok(replies.some((r) => r.status === 429 && /paused/.test(r.body.error)), "a pause for everyone kicked in");
  assert.equal((await tryCode(PIN, freshIp())).status, 429, "even the right code waits");
  assert.equal((await request("/api/data", { cookie })).status, 200, "unlocked devices keep working");
});
