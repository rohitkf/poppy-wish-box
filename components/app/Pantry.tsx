"use client";

import { AnimatePresence, motion } from "framer-motion";
import { useMemo, useRef, useState } from "react";
import { Icon } from "@/components/icons";
import { HereIndicator, Logo } from "@/components/ui/bits";
import { Sheet } from "@/components/ui/sheet";
import { cleanNumber, DatePicker, Select } from "@/components/ui/fields";
import { useSpace } from "@/components/app/SpaceProvider";
import { AppTabs } from "@/components/app/AppTabs";
import { BarcodeScanner } from "@/components/app/BarcodeScanner";
import { useNow } from "@/lib/client/clock";
import { useNav } from "@/lib/client/nav";
import {
  addDays,
  addMonths,
  expiryBadge,
  expiryLabel,
  freshness,
  MEASURES,
  openedLabel,
  PANTRY_CATEGORIES,
  PANTRY_UNITS,
  pantryCounts,
  quantityLabel,
  sortPantry,
  todayISO,
  type Freshness,
  freezeLabel,
  freezerMonths,
  isFreezer,
  packLabel,
} from "@/lib/client/pantry";
import { cn } from "@/lib/client/util";
import { formatDate } from "@/lib/calendar";
import type { PantryItem, ProductInfo } from "@/lib/types";

const DEFAULT_LOCATIONS = ["Fridge", "Freezer", "Pantry"];

/** Pantry data with safe defaults (an older cached copy may predate the pantry). */
export function usePantry() {
  const { data } = useSpace();
  const now = useNow();
  const today = todayISO(now ? new Date(now) : new Date());
  const items = useMemo(() => data.pantry ?? [], [data.pantry]);
  const locations = data.space.pantry_locations?.length ? data.space.pantry_locations : DEFAULT_LOCATIONS;
  const warnDays = data.space.expiry_warn_days ?? 3;
  const counts = useMemo(() => pantryCounts(items, today, warnDays), [items, today, warnDays]);
  return { items, locations, warnDays, today, counts };
}

const SECTION: Record<Freshness, { title: string; hint?: string }> = {
  expired: { title: "Expired", hint: "Check these first" },
  soon: { title: "Use soon" },
  fresh: { title: "Fresh" },
  undated: { title: "No date" },
};

const BADGE: Record<Freshness, string> = {
  expired: "bg-danger text-white",
  soon: "bg-warn-soft text-warn ring-1 ring-warn-line",
  fresh: "bg-teal-soft text-teal-ink",
  undated: "bg-sunken text-ink-3",
};

function PantryRow({ item, onOpen }: { item: PantryItem; onOpen: () => void }) {
  const { actions } = useSpace();
  const { today, warnDays } = usePantry();
  const f = freshness(item, today, warnDays);
  // Frozen and nowhere near its date: blue, so the freezer stands apart from the fridge.
  const frozenOk = isFreezer(item.location) && (f === "fresh" || f === "undated");
  const meta = [item.location, freezeLabel(item, today), packLabel(item), quantityLabel(item), item.category, openedLabel(item, today)].filter(Boolean);
  const many = item.quantity !== null && item.quantity > 1 && !MEASURES.includes(item.unit ?? "");
  return (
    <motion.li layout="position" initial={false} className="flex items-center gap-3 rounded-[14px] px-2 py-2.5">
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <span
          className={cn(
            "flex h-11 w-14 shrink-0 flex-col items-center justify-center rounded-xl text-[13px] leading-tight font-semibold tabular-nums",
            frozenOk ? "bg-weekend-soft text-weekend" : BADGE[f],
          )}
          aria-hidden
        >
          {frozenOk ? <Icon.Snow size={12} /> : null}
          {expiryBadge(item, today)}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-[16px] font-semibold">{item.name}</span>
          <span
            className={cn(
              "truncate text-[13px]",
              f === "expired" ? "font-medium text-danger" : f === "soon" ? "font-medium text-warn" : "text-ink-3",
            )}
          >
            {expiryLabel(item, today)}
            <span className="text-ink-3"> · {meta.join(" · ")}</span>
          </span>
        </span>
      </button>
      <button
        type="button"
        onClick={() =>
          many ? actions.updatePantry(item.id, { quantity: Number((item.quantity! - 1).toFixed(2)) }) : actions.removePantry(item.id, "Used up")
        }
        aria-label={many ? `Used one ${item.name}` : `${item.name} used up`}
        className="flex h-10 shrink-0 items-center gap-1 rounded-[10px] border border-line-2 px-2.5 text-[13px] font-medium text-ink-2 hover:bg-sunken"
      >
        {many ? (
          "−1"
        ) : (
          <>
            <Icon.Check size={15} /> Used
          </>
        )}
      </button>
    </motion.li>
  );
}

function Chip({ on, onClick, tone, children }: { on: boolean; onClick: () => void; tone?: "warn" | "danger"; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "h-9 shrink-0 rounded-full px-3.5 text-[14px] whitespace-nowrap transition-colors",
        on
          ? "bg-ink font-medium text-bg"
          : tone === "danger"
            ? "border border-danger-line text-danger"
            : tone === "warn"
              ? "border border-warn-line text-warn"
              : "border border-line-2 text-ink hover:bg-sunken",
      )}
    >
      {children}
    </button>
  );
}

/** Red/amber summary, shown on the Pantry tab and on the lists home. */
export function PantryAlert({ onOpen, compact }: { onOpen?: () => void; compact?: boolean }) {
  const { counts } = usePantry();
  if (!counts.expired && !counts.soon) return null;
  const danger = counts.expired > 0;
  const parts = [
    counts.expired ? `${counts.expired} expired` : null,
    counts.soon ? `${counts.soon} to use soon` : null,
  ].filter(Boolean);
  const Tag = onOpen ? "button" : "div";
  return (
    <Tag
      {...(onOpen ? { type: "button" as const, onClick: onOpen } : {})}
      className={cn(
        "flex w-full items-center gap-3 rounded-2xl border px-4 text-left",
        compact ? "py-2.5" : "py-3.5",
        danger ? "border-danger-line bg-danger-soft text-danger" : "border-warn-line bg-warn-soft text-warn",
      )}
    >
      <Icon.Alert size={20} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-[15px] font-semibold">Pantry: {parts.join(", ")}</span>
        {!compact ? (
          <span className="text-[13px] opacity-90">{danger ? "Check whether they're still OK, or bin them." : "Plan them into the next few meals."}</span>
        ) : null}
      </span>
      {onOpen ? <Icon.ChevronRight size={18} /> : null}
    </Tag>
  );
}

export function Pantry() {
  const { here } = useSpace();
  const { go } = useNav();
  const { items, locations, warnDays, today, counts } = usePantry();
  const [filter, setFilter] = useState<string>("all");
  const [editing, setEditing] = useState<PantryItem | "new" | "scan" | null>(null);

  const shown = useMemo(() => {
    const byFilter = items.filter((i) => {
      if (filter === "all") return true;
      if (filter === "attention") return ["expired", "soon"].includes(freshness(i, today, warnDays));
      return i.location === filter;
    });
    return sortPantry(byFilter, today, warnDays);
  }, [items, filter, today, warnDays]);
  const groups = (["expired", "soon", "fresh", "undated"] as Freshness[])
    .map((f) => ({ f, items: shown.filter((i) => freshness(i, today, warnDays) === f) }))
    .filter((g) => g.items.length);
  // Locations used by items but since removed from the list still get a chip.
  const allLocations = [...new Set([...locations, ...items.map((i) => i.location)])];

  return (
    <div className="flex min-h-full flex-col pb-32 lg:mx-auto lg:w-full lg:max-w-[760px] lg:px-10 lg:pb-12">
      <header className="flex items-center justify-between px-5 pt-5 pb-2 safe-top lg:hidden">
        <div className="flex items-center gap-2">
          <Logo />
          <span className="font-display text-[22px] font-semibold">Ours</span>
        </div>
        <div className="flex items-center gap-2.5">
          <HereIndicator here={here} />
          <button type="button" onClick={() => go({ view: "settings" })} aria-label="Settings" className="flex h-10 w-10 items-center justify-center rounded-xl hover:bg-sunken">
            <Icon.Settings />
          </button>
        </div>
      </header>
      <AppTabs />

      <div className="flex flex-col gap-4 px-5 pt-3 lg:px-0 lg:pt-10">
        <div className="flex items-center justify-between gap-3">
          <h1 className="font-display text-[36px] font-semibold tracking-[-0.5px] lg:text-[38px]">Pantry</h1>
          <div className="hidden items-center gap-2 lg:flex">
            <button
              type="button"
              onClick={() => setEditing("scan")}
              className="flex h-10 items-center gap-1.5 rounded-[10px] border border-line-2 px-3.5 text-[14px] font-semibold hover:bg-sunken"
            >
              <Icon.Barcode size={18} /> Scan
            </button>
            <button
              type="button"
              onClick={() => setEditing("new")}
              className="flex h-10 items-center gap-1.5 rounded-[10px] bg-clay px-4 text-[14px] font-semibold text-on-clay"
            >
              <Icon.Plus size={18} /> Add food
            </button>
          </div>
        </div>
        <PantryAlert onOpen={counts.expired || counts.soon ? () => setFilter("attention") : undefined} />
      </div>

      <div className="no-scrollbar flex gap-2 overflow-x-auto px-5 pt-4 lg:px-0">
        <Chip on={filter === "all"} onClick={() => setFilter("all")}>
          All {items.length}
        </Chip>
        {counts.expired + counts.soon ? (
          <Chip on={filter === "attention"} tone={counts.expired ? "danger" : "warn"} onClick={() => setFilter(filter === "attention" ? "all" : "attention")}>
            Needs attention {counts.expired + counts.soon}
          </Chip>
        ) : null}
        {allLocations.map((l) => (
          <Chip key={l} on={filter === l} onClick={() => setFilter(filter === l ? "all" : l)}>
            {l} {items.filter((i) => i.location === l).length}
          </Chip>
        ))}
      </div>

      {items.length === 0 ? (
        <div className="mx-5 mt-6 flex flex-col items-center gap-3 rounded-2xl border-[1.5px] border-dashed border-dash px-6 py-10 text-center lg:mx-0">
          <Icon.Jar size={28} />
          <p className="max-w-[300px] text-[15px] text-ink-2">
            Add what&apos;s in the fridge, freezer and cupboards with its expiry date. Things close to their date show up here first, in amber, then red.
          </p>
          <div className="flex items-center gap-4">
            <button type="button" onClick={() => setEditing("new")} className="text-[14px] font-semibold text-clay-ink">
              Add the first item
            </button>
            <button type="button" onClick={() => setEditing("scan")} className="flex items-center gap-1.5 text-[14px] font-semibold text-clay-ink">
              <Icon.Barcode size={16} /> Scan a barcode
            </button>
          </div>
        </div>
      ) : shown.length === 0 ? (
        <p className="px-5 py-10 text-center text-[15px] text-ink-3">Nothing here.</p>
      ) : (
        <div className="flex flex-col gap-4 pt-4">
          {groups.map((g) => (
            <section key={g.f} aria-label={SECTION[g.f].title} className="px-3 lg:px-0">
              <h2
                className={cn(
                  "px-2 pb-1 text-[13px] font-semibold tracking-[0.6px] uppercase",
                  g.f === "expired" ? "text-danger" : g.f === "soon" ? "text-warn" : "text-ink-3",
                )}
              >
                {SECTION[g.f].title} · {g.items.length}
              </h2>
              <ul className="flex flex-col gap-0.5">
                <AnimatePresence initial={false}>
                  {g.items.map((i) => (
                    <PantryRow key={i.id} item={i} onOpen={() => setEditing(i)} />
                  ))}
                </AnimatePresence>
              </ul>
            </section>
          ))}
        </div>
      )}

      <div className="bar fixed right-5 bottom-7 left-5 z-30 mx-auto flex max-w-[560px] gap-2 lg:hidden">
        <button
          type="button"
          onClick={() => setEditing("new")}
          className="flex h-[56px] flex-1 items-center justify-center gap-2 rounded-[18px] bg-clay text-[16px] font-semibold text-on-clay shadow-float safe-bottom"
        >
          <Icon.Plus size={20} /> Add food
        </button>
        <button
          type="button"
          onClick={() => setEditing("scan")}
          aria-label="Scan a barcode"
          className="flex h-[56px] w-[56px] shrink-0 items-center justify-center rounded-[18px] bg-surface text-ink shadow-float ring-1 ring-line-2 safe-bottom"
        >
          <Icon.Barcode size={24} />
        </button>
      </div>

      <PantryEditor
        key={typeof editing === "string" ? editing : (editing?.id ?? "none")}
        item={typeof editing === "string" ? undefined : (editing ?? undefined)}
        scanFirst={editing === "scan"}
        open={editing !== null}
        defaultLocation={filter !== "all" && filter !== "attention" ? filter : undefined}
        onOpenChange={(v) => !v && setEditing(null)}
      />
    </div>
  );
}

type Lookup = { state: "idle" } | { state: "loading" } | { state: "found"; source: ProductInfo["source"] } | { state: "unknown" } | { state: "offline" };

function PantryEditor({
  item,
  open,
  onOpenChange,
  defaultLocation,
  scanFirst,
}: {
  item?: PantryItem;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  defaultLocation?: string;
  /** Open the camera straight away (the barcode button). */
  scanFirst?: boolean;
}) {
  const { actions } = useSpace();
  const { locations, today } = usePantry();
  const [name, setName] = useState(item?.name ?? "");
  const [location, setLocation] = useState(item?.location ?? defaultLocation ?? locations[0]);
  const [category, setCategory] = useState(item?.category ?? "");
  const [quantity, setQuantity] = useState(item?.quantity != null ? String(item.quantity) : "");
  const [unit, setUnit] = useState(item?.unit ?? "");
  // `expires` is the date the warnings use; `pack` the date printed on the pack. Until the food is
  // frozen or defrosted they're the same date.
  const [expires, setExpires] = useState(item?.expires_on ?? "");
  const [pack, setPack] = useState(item?.package_expires_on ?? (item && !item.frozen_on && !item.defrosted_on ? (item.expires_on ?? "") : ""));
  const [frozen, setFrozen] = useState(item?.frozen_on ?? "");
  const [defrosted, setDefrosted] = useState(item?.defrosted_on ?? "");
  const [opened, setOpened] = useState(item?.opened_on ?? "");
  const inFreezer = isFreezer(location);
  const freezerPlace = locations.find(isFreezer) ?? "Freezer";
  const thawPlace = locations.find((l) => !isFreezer(l)) ?? "Fridge";

  /** Into the freezer: keep the pack date, note today, and suggest a "use frozen by" date. */
  const freeze = (place = freezerPlace, cat = category) => {
    setLocation(place);
    const on = frozen && !defrosted ? frozen : today;
    setFrozen(on);
    setDefrosted("");
    setPack(pack || expires);
    setExpires(addMonths(on, freezerMonths(cat)));
  };
  /** Out to defrost: eat within a day (NHS / Food Standards Agency advice). */
  const defrost = (place = thawPlace) => {
    setLocation(place);
    setDefrosted(today);
    setExpires(addDays(today, 1));
  };
  const pickLocation = (l: string, cat = category) => {
    if (isFreezer(l) && !inFreezer) freeze(l, cat);
    else if (!isFreezer(l) && inFreezer && frozen) defrost(l);
    else setLocation(l);
  };
  const nameRef = useRef<HTMLInputElement>(null);
  const allLocations = [...new Set([...locations, ...(item ? [item.location] : [])])];

  // Barcode scanning (new items only): look the code up, then fill in what's known. The date
  // stays yours to enter: a barcode doesn't carry it.
  const [scanning, setScanning] = useState(!!scanFirst && !item);
  const [barcode, setBarcode] = useState("");
  const [lookup, setLookup] = useState<Lookup>({ state: "idle" });
  const lookupRun = useRef(0);

  /** Where a product probably lives, from its category: your own places' names decide. */
  const guessLocation = (cat: string | null) => {
    const find = (re: RegExp) => locations.find((l) => re.test(l));
    if (cat === "Frozen") return find(/freez/i);
    if (cat === "Dairy" || cat === "Meat & fish") return find(/fridge/i);
    if (cat) return find(/pantry|cupboard|larder|shelf/i);
    return undefined;
  };

  const applyProduct = (p: ProductInfo) => {
    setName(p.name);
    if (p.category) setCategory(p.category);
    if (p.unit) setUnit(p.unit);
    setQuantity(p.quantity !== null ? String(p.quantity) : "");
    // Where you kept it last time wins; else a guess, unless you came from a place's own list.
    const place = (p.location && allLocations.includes(p.location) ? p.location : undefined) ?? (defaultLocation ? undefined : guessLocation(p.category));
    if (place && place !== location) pickLocation(place, p.category ?? category);
  };

  const onScanned = async (code: string) => {
    setScanning(false);
    setBarcode(code);
    setLookup({ state: "loading" });
    const run = ++lookupRun.current;
    let next: Lookup = { state: "offline" };
    try {
      const res = await fetch(`/api/products/${code}`, { credentials: "same-origin", cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as { found?: boolean; product?: ProductInfo };
      if (run !== lookupRun.current) return;
      if (res.ok && body.found && body.product) {
        applyProduct(body.product);
        next = { state: "found", source: body.product.source };
      } else if (res.status === 404) next = { state: "unknown" };
    } catch {
      if (run !== lookupRun.current) return;
    }
    setLookup(next);
    if (next.state !== "found") setTimeout(() => nameRef.current?.focus(), 50);
  };

  const values = () => ({
    name: name.trim(),
    location,
    category: category || null,
    quantity: quantity.trim() === "" ? null : Math.max(0, Number(quantity)),
    unit: unit || null,
    expires_on: expires || null,
    opened_on: opened || null,
    package_expires_on: pack || (!frozen && !defrosted ? expires || null : null),
    frozen_on: frozen || null,
    defrosted_on: defrosted || null,
    ...(!item && { barcode: barcode || null }),
  });

  const save = (again: boolean) => {
    const v = values();
    if (!v.name || (v.quantity !== null && !Number.isFinite(v.quantity))) return;
    if (item) actions.updatePantry(item.id, v);
    else actions.addPantry(v);
    if (again) {
      const scanNext = !!barcode;
      setName("");
      setQuantity("");
      setUnit("");
      setExpires("");
      setPack("");
      setFrozen("");
      setDefrosted("");
      setOpened("");
      setBarcode("");
      setLookup({ state: "idle" });
      lookupRun.current++;
      if (scanNext) setScanning(true);
      else nameRef.current?.focus();
    } else onOpenChange(false);
  };

  const quick = [
    { label: "+3 days", value: addDays(today, 3) },
    { label: "+1 week", value: addDays(today, 7) },
    { label: "+2 weeks", value: addDays(today, 14) },
    { label: "+1 month", value: addMonths(today, 1) },
    { label: "+6 months", value: addMonths(today, 6) },
  ];
  const label = "text-[14px] font-semibold";
  const field = "h-11 min-w-0 rounded-xl border border-line-2 bg-surface px-3 text-[16px] outline-none focus:border-ink";

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={item ? "Edit item" : "Add food"}
      footer={
        <div className="flex flex-col gap-2">
          <div className="flex gap-2">
            <button
              type="button"
              disabled={!name.trim()}
              onClick={() => save(false)}
              className="h-[50px] flex-1 rounded-[14px] bg-clay text-[16px] font-semibold text-on-clay disabled:opacity-50"
            >
              {item ? "Save" : "Add"}
            </button>
            {!item ? (
              <button
                type="button"
                disabled={!name.trim()}
                onClick={() => save(true)}
                className="h-[50px] flex-1 rounded-[14px] border border-line-2 text-[15px] font-medium disabled:opacity-50"
              >
                {barcode ? "Add & scan next" : "Add & another"}
              </button>
            ) : null}
          </div>
          {item ? (
            <button
              type="button"
              onClick={() => {
                actions.removePantry(item.id);
                onOpenChange(false);
              }}
              className="h-11 rounded-[14px] text-[15px] font-medium text-danger"
            >
              Remove from pantry
            </button>
          ) : null}
        </div>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save(false);
        }}
        className="flex flex-col gap-4 pt-2"
      >
        {!item ? <ScanStatus barcode={barcode} lookup={lookup} onScan={() => setScanning(true)} /> : null}

        <label className="flex flex-col gap-1.5">
          <span className={label}>What is it?</span>
          <input
            ref={nameRef}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Greek yoghurt"
            maxLength={120}
            autoFocus={!item && !scanFirst}
            enterKeyHint="done"
            className={field}
          />
        </label>

        <fieldset className="flex flex-col gap-1.5">
          <legend className={cn(label, "mb-1.5")}>Where is it?</legend>
          <div className="flex flex-wrap gap-2">
            {allLocations.map((l) => (
              <button
                key={l}
                type="button"
                aria-pressed={location === l}
                onClick={() => pickLocation(l)}
                className={cn(
                  "h-10 rounded-full px-4 text-[14px]",
                  location === l ? "bg-teal font-semibold text-white" : "border border-line-2 text-ink-2",
                )}
              >
                {l}
              </button>
            ))}
          </div>
        </fieldset>

        {inFreezer ? (
          <div className="flex flex-col gap-3 rounded-2xl border border-weekend/25 bg-weekend-soft p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[14px] font-semibold text-weekend">
                <Icon.Snow size={16} /> In the freezer
              </span>
              <button type="button" onClick={() => defrost()} className="h-9 rounded-full bg-surface px-3.5 text-[13px] font-semibold text-ink shadow-sm">
                Defrost it
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-[13px] font-medium text-ink-2">Date on the pack</span>
                <DatePicker label="Date on the pack" value={pack || null} onChange={(v) => setPack(v ?? "")} placeholder="None" clearable format="dayMonthYear" />
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-[13px] font-medium text-ink-2">Frozen on</span>
                <DatePicker
                  label="Frozen on"
                  value={frozen || null}
                  max={today}
                  onChange={(v) => {
                    const on = v ?? today;
                    setFrozen(on);
                    setExpires(addMonths(on, freezerMonths(category)));
                  }}
                  format="dayMonthYear"
                />
              </div>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-[13px] font-medium text-ink-2">Use frozen by (this is the date we warn you about)</span>
              <DatePicker label="Use frozen by" value={expires || null} onChange={(v) => setExpires(v ?? "")} placeholder="No date" clearable />
              <div className="no-scrollbar -mx-1 flex gap-1.5 overflow-x-auto px-1 pt-1">
                {[1, 3, 6, 12].map((n) => {
                  const v = addMonths(frozen || today, n);
                  return (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setExpires(v)}
                      className={cn("h-8 shrink-0 rounded-full px-3 text-[13px]", expires === v ? "bg-ink font-medium text-bg" : "bg-surface text-ink-2")}
                    >
                      {n === 12 ? "1 year" : `${n} month${n === 1 ? "" : "s"}`}
                    </button>
                  );
                })}
              </div>
              <p className="text-[12px] text-ink-3">
                Suggested: {freezerMonths(category)} months{category ? ` for ${category.toLowerCase()}` : ""} from the day it was frozen.
              </p>
            </div>
          </div>
        ) : defrosted ? (
          <div className="flex flex-col gap-3 rounded-2xl border border-warn-line bg-warn-soft p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[14px] font-semibold text-warn">Defrosted {defrosted === today ? "today" : formatDate(defrosted, "dayMonth")}: eat within 24 hours</span>
              <button type="button" onClick={() => freeze()} className="h-9 shrink-0 rounded-full bg-surface px-3.5 text-[13px] font-semibold text-ink shadow-sm">
                Back in freezer
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-[13px] font-medium text-ink-2">Use by</span>
                <DatePicker label="Use by" value={expires || null} onChange={(v) => setExpires(v ?? "")} placeholder="No date" clearable format="dayMonthYear" />
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-[13px] font-medium text-ink-2">Date on the pack</span>
                <DatePicker label="Date on the pack" value={pack || null} onChange={(v) => setPack(v ?? "")} placeholder="None" clearable format="dayMonthYear" />
              </div>
            </div>
            {frozen ? <p className="text-[12px] text-ink-3">Was frozen on {formatDate(frozen, "dayMonthYear")}. Only refreeze food that has been cooked since.</p> : null}
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className={label}>Best before / use by</span>
              <button type="button" onClick={() => freeze()} className="flex h-8 items-center gap-1.5 rounded-full bg-weekend-soft px-3 text-[13px] font-semibold text-weekend">
                <Icon.Snow size={14} /> Freeze it
              </button>
            </div>
            <div className="flex items-center gap-2">
              <DatePicker
                label="Best before"
                value={expires || null}
                onChange={(v) => {
                  setExpires(v ?? "");
                  setPack(v ?? "");
                }}
                placeholder="No date"
                clearable
                className="flex-1"
              />
              {expires ? (
                <button
                  type="button"
                  onClick={() => {
                    setExpires("");
                    setPack("");
                  }}
                  className="h-11 px-2 text-[14px] text-ink-3"
                >
                  Clear
                </button>
              ) : null}
            </div>
            <div className="no-scrollbar -mx-1 flex gap-1.5 overflow-x-auto px-1 pt-1">
              {quick.map((q) => (
                <button
                  key={q.label}
                  type="button"
                  onClick={() => {
                    setExpires(q.value);
                    setPack(q.value);
                  }}
                  className={cn("h-8 shrink-0 rounded-full px-3 text-[13px]", expires === q.value ? "bg-ink font-medium text-bg" : "bg-sunken text-ink-2")}
                >
                  {q.label}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1.5">
            <span className={label}>Quantity</span>
            <input
              type="text"
              inputMode="decimal"
              value={quantity}
              onChange={(e) => setQuantity(cleanNumber(e.target.value))}
              placeholder="e.g. 2"
              className={field}
            />
          </label>
          <div className="flex flex-col gap-1.5">
            <span className={label}>Unit</span>
            <Select
              label="Unit"
              value={unit}
              onChange={setUnit}
              options={[...new Set([...PANTRY_UNITS, unit])].map((u) => ({ value: u, label: u || "items" }))}
            />
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className={label}>Category</span>
          <Select
            label="Category"
            value={category}
            onChange={setCategory}
            options={[{ value: "", label: "None" }, ...[...new Set([...PANTRY_CATEGORIES, ...(category ? [category] : [])])].map((c) => ({ value: c, label: c }))]}
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <span className={label}>Opened</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-pressed={!opened}
              onClick={() => setOpened("")}
              className={cn("h-11 rounded-xl px-3.5 text-[14px]", !opened ? "bg-teal font-semibold text-white" : "border border-line-2 text-ink-2")}
            >
              Not opened
            </button>
            <button
              type="button"
              aria-pressed={opened === today}
              onClick={() => setOpened(today)}
              className={cn(
                "h-11 rounded-xl px-3.5 text-[14px]",
                opened === today ? "bg-teal font-semibold text-white" : "border border-line-2 text-ink-2",
              )}
            >
              Today
            </button>
            <DatePicker
              label="Opened on"
              value={opened && opened !== today ? opened : null}
              max={today}
              onChange={(v) => setOpened(v ?? "")}
              placeholder="Another day"
              format="dayMonthYear"
              className="flex-1"
            />
          </div>
        </div>
        <button type="submit" className="sr-only">
          Save
        </button>
      </form>
      {!item ? <BarcodeScanner open={scanning} onOpenChange={setScanning} onCode={onScanned} /> : null}
    </Sheet>
  );
}

/** The scan button at the top of a new item, and what the last scan found. */
function ScanStatus({ barcode, lookup, onScan }: { barcode: string; lookup: Lookup; onScan: () => void }) {
  if (!barcode) {
    return (
      <button
        type="button"
        onClick={onScan}
        className="flex h-12 items-center justify-center gap-2 rounded-xl border border-dashed border-dash text-[15px] font-semibold text-ink-2 hover:bg-sunken"
      >
        <Icon.Barcode size={20} /> Scan the barcode to fill this in
      </button>
    );
  }
  const text =
    lookup.state === "loading"
      ? "Looking it up…"
      : lookup.state === "found"
        ? lookup.source === "mine"
          ? "Filled in the way you saved it last time. Add the date from the pack."
          : "Found on Open Food Facts. Check the details, then add the date from the pack."
        : lookup.state === "unknown"
          ? "Not known yet. Type its name below; next time this barcode fills it in."
          : lookup.state === "offline"
            ? "Couldn't look it up just now. Type its name; the barcode is saved with it."
            : "";
  const tone = lookup.state === "found" ? "border-teal/30 bg-teal-soft" : lookup.state === "loading" ? "border-line-2 bg-sunken" : "border-warn-line bg-warn-soft";
  return (
    <div className={cn("flex items-center gap-3 rounded-2xl border px-3.5 py-3", tone)} role="status" aria-live="polite">
      <Icon.Barcode size={20} className="shrink-0 text-ink-2" />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="text-[14px] font-medium text-ink">{text}</span>
        <span className="text-[12px] text-ink-3 tabular-nums">{barcode}</span>
      </div>
      <button type="button" onClick={onScan} className="h-9 shrink-0 rounded-full bg-surface px-3.5 text-[13px] font-semibold text-ink shadow-sm">
        Scan again
      </button>
    </div>
  );
}
