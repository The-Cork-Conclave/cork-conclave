"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import Image from "next/image";
import { useRouter, useSearchParams } from "next/navigation";
import toast from "react-hot-toast";
import { Loader2, Minus, Plus, Trash2 } from "lucide-react";
import PhoneInput, { isValidPhoneNumber, type Value as PhoneValue } from "react-phone-number-input";

import { celebratePaymentSuccess } from "@/lib/celebrate-payment-success";
import {
  createMerchCheckout,
  type MerchCheckoutItem,
  type MerchProduct,
} from "@/lib/public-merch";

type ShirtUnit = {
  id: string;
  colorLabel: string;
  size: string;
};

type CartLine = {
  id: string;
  productId: string;
  name: string;
  email: string;
  phone: string;
  fulfillment: "pickup" | "delivery";
  address: string;
  note: string;
  units: ShirtUnit[];
};

type StoredCartLine = Partial<CartLine> & {
  productId?: string;
  quantity?: number;
  colorLabel?: string;
  size?: string;
};

const CART_KEY = "cork-merch-cart";
const LEGACY_SELECTED_KEY = "cork-merch-selected-product";
const LEGACY_DRAFT_PREFIX = "cork-merch-draft:";

function normalizeAddress(addr: string) {
  return addr.trim().toLowerCase().split(/\s+/).filter(Boolean).join(" ");
}

function formatNaira(kobo: number) {
  return `₦${Math.trunc(kobo / 100).toLocaleString()}`;
}

function isValidEmail(email: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function newUnit(product: MerchProduct, index: number): ShirtUnit {
  return {
    id: `${product.id}-unit-${Date.now()}-${index}`,
    colorLabel: product.colors[0] ?? "",
    size: product.sizes[0] ?? "",
  };
}

function newLine(product: MerchProduct): CartLine {
  return {
    id: `${product.id}-${Date.now()}`,
    productId: product.id,
    name: "",
    email: "",
    phone: "",
    fulfillment: "pickup",
    address: "",
    note: "",
    units: [newUnit(product, 0)],
  };
}

function sanitizeUnit(
  unit: Partial<ShirtUnit> | undefined,
  product: MerchProduct,
  index: number,
): ShirtUnit {
  const colorLabel =
    unit && typeof unit.colorLabel === "string" && product.colors.includes(unit.colorLabel)
      ? unit.colorLabel
      : (product.colors[0] ?? "");
  const size =
    unit && typeof unit.size === "string" && product.sizes.includes(unit.size)
      ? unit.size
      : (product.sizes[0] ?? "");
  return {
    id:
      unit && typeof unit.id === "string" && unit.id
        ? unit.id
        : `${product.id}-unit-${index}`,
    colorLabel,
    size,
  };
}

function sanitizeLine(line: StoredCartLine, product: MerchProduct | undefined, index: number): CartLine | null {
  if (!product || typeof line.productId !== "string") return null;

  let units: ShirtUnit[] = [];
  if (Array.isArray(line.units) && line.units.length > 0) {
    units = line.units.slice(0, 20).map((unit, unitIndex) => sanitizeUnit(unit, product, unitIndex));
  } else {
    const quantity = Math.min(20, Math.max(1, Math.trunc(Number(line.quantity) || 1)));
    const legacyColor =
      typeof line.colorLabel === "string" && product.colors.includes(line.colorLabel)
        ? line.colorLabel
        : (product.colors[0] ?? "");
    const legacySize =
      typeof line.size === "string" && product.sizes.includes(line.size)
        ? line.size
        : (product.sizes[0] ?? "");
    for (let i = 0; i < quantity; i++) {
      units.push({
        id: `${product.id}-unit-${index}-${i}`,
        colorLabel: legacyColor,
        size: legacySize,
      });
    }
  }

  return {
    id: typeof line.id === "string" && line.id ? line.id : `${product.id}-${index}`,
    productId: product.id,
    name: typeof line.name === "string" ? line.name : "",
    email: typeof line.email === "string" ? line.email : "",
    phone: typeof line.phone === "string" ? line.phone : "",
    fulfillment: line.fulfillment === "delivery" ? "delivery" : "pickup",
    address: typeof line.address === "string" ? line.address : "",
    note: typeof line.note === "string" ? line.note : "",
    units,
  };
}

function loadCart(products: MerchProduct[]): CartLine[] {
  try {
    const raw = window.localStorage.getItem(CART_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { lines?: StoredCartLine[] };
    if (!Array.isArray(parsed.lines)) return [];
    const byId = new Map(products.map((p) => [p.id, p]));
    const lines: CartLine[] = [];
    for (let i = 0; i < parsed.lines.length; i++) {
      const line = parsed.lines[i];
      const cleaned = sanitizeLine(line, byId.get(line.productId ?? ""), i);
      if (cleaned) lines.push(cleaned);
    }
    return lines;
  } catch {
    return [];
  }
}

function saveCart(lines: CartLine[]) {
  try {
    window.localStorage.setItem(CART_KEY, JSON.stringify({ lines }));
  } catch {
    // ignore quota / private mode
  }
}

export function clearMerchDrafts() {
  try {
    window.localStorage.removeItem(CART_KEY);
    window.localStorage.removeItem(LEGACY_SELECTED_KEY);
    const toRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key?.startsWith(LEGACY_DRAFT_PREFIX)) toRemove.push(key);
    }
    for (let i = 0; i < toRemove.length; i++) {
      window.localStorage.removeItem(toRemove[i]);
    }
  } catch {
    // ignore
  }
}

function estimateTotal(lines: CartLine[], productsById: Map<string, MerchProduct>) {
  let total = 0;
  const feeByAddress = new Map<string, number>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const product = productsById.get(line.productId);
    if (!product) continue;
    total += product.price_in_kobo * line.units.length;
    if (line.fulfillment === "delivery") {
      const key = normalizeAddress(line.address);
      if (!key) continue;
      const prev = feeByAddress.get(key) ?? 0;
      if (product.delivery_fee_in_kobo > prev) {
        feeByAddress.set(key, product.delivery_fee_in_kobo);
      }
    }
  }

  feeByAddress.forEach((fee) => {
    total += fee;
  });
  return total;
}

type Props = {
  products: MerchProduct[];
};

const phoneShellStyle: CSSProperties = {
  color: "#f5ebe0",
  background: "rgba(61, 28, 45, 0.6)",
  border: "1px solid rgba(255,255,255,0.1)",
  ["--PhoneInput-color--focus" as keyof CSSProperties]: "#ff6b6b",
  ["--PhoneInputCountryFlag-borderColor" as keyof CSSProperties]: "rgba(255,255,255,0.15)",
  ["--PhoneInputCountryFlag-borderColor--focus" as keyof CSSProperties]: "#ff6b6b",
  ["--PhoneInputCountrySelectArrow-color" as keyof CSSProperties]: "rgba(245,235,224,0.6)",
  ["--PhoneInputCountrySelectArrow-color--focus" as keyof CSSProperties]: "#f5ebe0",
};

export function MerchCheckout({ products }: Props) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const handledSuccess = useRef(false);
  const [lines, setLines] = useState<CartLine[]>([]);
  const [draftReady, setDraftReady] = useState(false);
  const [wipingSuccess, setWipingSuccess] = useState(false);
  const [pickingDesign, setPickingDesign] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const productsById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  useEffect(() => {
    if (searchParams.get("success") === "true") {
      if (!handledSuccess.current) {
        handledSuccess.current = true;
        setWipingSuccess(true);
        clearMerchDrafts();
        setLines([]);
        celebratePaymentSuccess("Payment received. Thanks for your order!");
        router.replace("/merch");
      }
      setDraftReady(true);
      return;
    }
    if (handledSuccess.current) {
      setDraftReady(true);
      return;
    }
    setLines(loadCart(products));
    setDraftReady(true);
  }, [products, router, searchParams]);

  useEffect(() => {
    if (!draftReady || wipingSuccess) return;
    saveCart(lines);
  }, [draftReady, lines, wipingSuccess]);

  const totalUnits = useMemo(
    () => lines.reduce((sum, line) => sum + line.units.length, 0),
    [lines],
  );
  const totalKobo = useMemo(() => estimateTotal(lines, productsById), [lines, productsById]);

  const productsInCart = useMemo(() => new Set(lines.map((l) => l.productId)), [lines]);
  const availableToAdd = products.filter((p) => !productsInCart.has(p.id));

  function updateLine(id: string, patch: Partial<CartLine>) {
    setLines((prev) => prev.map((line) => (line.id === id ? { ...line, ...patch } : line)));
  }

  function updateUnit(lineId: string, unitId: string, patch: Partial<ShirtUnit>) {
    setLines((prev) =>
      prev.map((line) => {
        if (line.id !== lineId) return line;
        return {
          ...line,
          units: line.units.map((unit) => (unit.id === unitId ? { ...unit, ...patch } : unit)),
        };
      }),
    );
  }

  function addDesign(product: MerchProduct) {
    setLines((prev) => {
      const units = prev.reduce((sum, line) => sum + line.units.length, 0);
      const existing = prev.find((line) => line.productId === product.id);
      if (existing) {
        if (units >= 20) {
          toast.error("You can order at most 20 shirts.");
          return prev;
        }
        return prev.map((line) =>
          line.id === existing.id
            ? { ...line, units: [...line.units, newUnit(product, line.units.length)] }
            : line,
        );
      }
      if (units >= 20) {
        toast.error("You can order at most 20 shirts.");
        return prev;
      }
      return [...prev, newLine(product)];
    });
    setPickingDesign(false);
  }

  function setQuantity(lineId: string, quantity: number) {
    const next = Math.min(20, Math.max(1, quantity));
    setLines((prev) => {
      const current = prev.find((line) => line.id === lineId);
      if (!current) return prev;
      const product = productsById.get(current.productId);
      if (!product) return prev;
      const others = prev.reduce((sum, line) => sum + line.units.length, 0) - current.units.length;
      if (others + next > 20) {
        toast.error("You can order at most 20 shirts.");
        return prev;
      }
      let units = current.units;
      if (next > units.length) {
        const added: ShirtUnit[] = [];
        for (let i = units.length; i < next; i++) {
          const last = units[units.length - 1];
          added.push({
            id: `${product.id}-unit-${Date.now()}-${i}`,
            colorLabel: last?.colorLabel || product.colors[0] || "",
            size: last?.size || product.sizes[0] || "",
          });
        }
        units = [...units, ...added];
      } else if (next < units.length) {
        units = units.slice(0, next);
      }
      return prev.map((line) => (line.id === lineId ? { ...line, units } : line));
    });
  }

  function validate(): string | null {
    if (lines.length < 1) return "Add at least one design.";
    if (totalUnits > 20) return "Please order at most 20 shirts total.";
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const product = productsById.get(line.productId);
      const label = product?.name ?? `Design ${i + 1}`;
      if (!product) return `${label}: product is no longer available.`;
      if (!line.name.trim()) return `${label}: enter a name.`;
      if (line.name.trim().split(/\s+/).length < 2) {
        if (lines.length === 1) {
          return "Please add a last name as well.";
        }
        return `Please add a last name for ${label}.`;
      }
      if (!line.phone.trim()) return `${label}: enter a phone number.`;
      if (!isValidPhoneNumber(line.phone)) return `${label}: enter a valid phone number.`;
      if (i === 0) {
        if (!line.email.trim() || !isValidEmail(line.email.trim())) {
          return `${label}: enter a valid email.`;
        }
      } else if (line.email.trim() && !isValidEmail(line.email.trim())) {
        return `${label}: enter a valid email or leave blank to use the first.`;
      }
      if (line.units.length < 1) return `${label}: add at least one shirt.`;
      for (let u = 0; u < line.units.length; u++) {
        const unit = line.units[u];
        const unitLabel = line.units.length > 1 ? `${label} · shirt ${u + 1}` : label;
        if (!unit.colorLabel) return `${unitLabel}: choose a color.`;
        if (!unit.size) return `${unitLabel}: choose a size.`;
      }
      if (line.fulfillment === "delivery" && !line.address.trim()) {
        return `${label}: enter a delivery address.`;
      }
    }
    return null;
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (isSubmitting) return;
    const validation = validate();
    if (validation) {
      toast.error(validation);
      return;
    }

    const items: MerchCheckoutItem[] = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const email = line.email.trim().toLowerCase();
      for (let u = 0; u < line.units.length; u++) {
        const unit = line.units[u];
        const item: MerchCheckoutItem = {
          product_id: line.productId,
          quantity: 1,
          recipient_name: line.name.trim(),
          recipient_phone: line.phone.trim(),
          color_label: unit.colorLabel,
          size: unit.size,
          fulfillment_type: line.fulfillment,
          delivery_address: line.fulfillment === "delivery" ? line.address.trim() : null,
          delivery_note: line.fulfillment === "delivery" && line.note.trim() ? line.note.trim() : null,
        };
        if ((i === 0 && u === 0) || email) {
          item.recipient_email = email;
        }
        items.push(item);
      }
    }

    const toastId = toast.loading("Creating checkout…");
    setIsSubmitting(true);
    try {
      const result = await createMerchCheckout(items);
      if (!result.ok) {
        toast.error(result.error, { id: toastId });
        return;
      }
      toast.success("Redirecting to payment…", { id: toastId });
      window.location.assign(result.checkout_url);
    } catch {
      toast.error("Network error. Please try again.", { id: toastId });
    } finally {
      setIsSubmitting(false);
    }
  }

  if (!draftReady) {
    return <p className="text-sm text-cork-blush">Loading…</p>;
  }

  if (lines.length === 0) {
    return (
      <div className="space-y-8">
        <div>
          <h1 className="font-display text-3xl text-cork-cream md:text-4xl">Merch</h1>
          <p className="mt-2 text-sm text-cork-blush">Pick a design to get started.</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {products.map((product) => (
            <button
              key={product.id}
              type="button"
              onClick={() => addDesign(product)}
              className="overflow-hidden rounded-xl border border-white/10 bg-cork-plum-light/30 text-left transition hover:border-cork-coral/60"
            >
              <div className="relative aspect-square w-full bg-cork-plum-light/40">
                {product.image_url ? (
                  <Image
                    src={product.image_url}
                    alt={product.name}
                    fill
                    className="object-cover"
                    sizes="(max-width: 768px) 100vw, 20rem"
                    unoptimized
                  />
                ) : null}
              </div>
              <div className="space-y-1 p-4">
                <p className="font-display text-lg text-cork-cream">{product.name}</p>
                <p className="text-sm text-cork-coral">{formatNaira(product.price_in_kobo)}</p>
              </div>
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-8">
      <div>
        <h1 className="font-display text-3xl text-cork-cream md:text-4xl">Your order</h1>
        <p className="mt-2 text-sm text-cork-blush">
          Set color and size for each shirt. Add another design for a different print.
        </p>
      </div>

      <div className="space-y-6">
        {lines.map((line, index) => {
          const product = productsById.get(line.productId);
          if (!product) return null;
          return (
            <div
              key={line.id}
              className="grid gap-5 rounded-xl border border-white/10 bg-cork-plum-light/30 p-4 md:grid-cols-[18rem_1fr] md:gap-6 md:p-5"
            >
              <div className="space-y-3">
                <div className="relative mx-auto aspect-square w-full max-w-[18rem] overflow-hidden rounded-xl bg-cork-plum-light/40">
                  {product.image_url ? (
                    <Image
                      src={product.image_url}
                      alt={product.name}
                      fill
                      className="object-cover"
                      sizes="18rem"
                      unoptimized
                      priority={index === 0}
                    />
                  ) : null}
                </div>
                <div>
                  <p className="font-display text-xl text-cork-cream">{product.name}</p>
                  <p className="mt-1 text-sm text-cork-coral">
                    {formatNaira(product.price_in_kobo)} each
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="inline-flex items-center gap-2">
                    <span className="text-xs text-cork-blush">Qty</span>
                    <button
                      type="button"
                      onClick={() => setQuantity(line.id, line.units.length - 1)}
                      disabled={line.units.length <= 1}
                      className="rounded-md border border-white/15 p-1.5 text-cork-blush disabled:opacity-40"
                      aria-label="Decrease quantity"
                    >
                      <Minus className="size-3.5" />
                    </button>
                    <span className="min-w-6 text-center text-sm text-cork-cream">
                      {line.units.length}
                    </span>
                    <button
                      type="button"
                      onClick={() => setQuantity(line.id, line.units.length + 1)}
                      className="rounded-md border border-white/15 p-1.5 text-cork-blush"
                      aria-label="Increase quantity"
                    >
                      <Plus className="size-3.5" />
                    </button>
                  </div>
                  {lines.length > 1 || availableToAdd.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setLines((prev) => prev.filter((l) => l.id !== line.id))}
                      className="text-cork-blush hover:text-cork-coral"
                      aria-label={`Remove ${product.name}`}
                    >
                      <Trash2 className="size-4" />
                    </button>
                  ) : null}
                </div>

                <div className="grid gap-2.5 sm:grid-cols-2">
                  <label className="block text-[11px] text-cork-blush">
                    Name
                    <input
                      value={line.name}
                      onChange={(e) => updateLine(line.id, { name: e.target.value })}
                      className="mt-1 w-full rounded-md border border-white/10 bg-cork-plum/60 px-2.5 py-1.5 text-xs text-cork-cream outline-none focus:border-cork-coral"
                      autoComplete="name"
                    />
                  </label>
                  <label className="block text-[11px] text-cork-blush">
                    Phone
                    <div
                      className="mt-1 w-full rounded-md px-2.5 py-1.5 text-xs"
                      style={phoneShellStyle}
                    >
                      <PhoneInput
                        international
                        defaultCountry="NG"
                        placeholder="Enter phone number"
                        value={(line.phone || undefined) as PhoneValue | undefined}
                        onChange={(value) => updateLine(line.id, { phone: value ?? "" })}
                        autoComplete="tel"
                        numberInputProps={{
                          required: true,
                          className:
                            "w-full bg-transparent text-xs text-cork-cream outline-none border-0 p-0 focus:ring-0 focus:outline-none placeholder:text-cork-blush/70",
                        }}
                      />
                    </div>
                  </label>
                  <label className="block text-[11px] text-cork-blush sm:col-span-2">
                    Email{index === 0 ? "" : " (optional — uses first if blank)"}
                    <input
                      type="email"
                      value={line.email}
                      onChange={(e) => updateLine(line.id, { email: e.target.value })}
                      className="mt-1 w-full rounded-md border border-white/10 bg-cork-plum/60 px-2.5 py-1.5 text-xs text-cork-cream outline-none focus:border-cork-coral"
                      autoComplete="email"
                    />
                  </label>
                </div>

                <div className="space-y-3">
                  {line.units.map((unit, unitIndex) => (
                    <div
                      key={unit.id}
                      className="space-y-3 rounded-lg border border-white/10 bg-cork-plum/40 p-3"
                    >
                      {line.units.length > 1 ? (
                        <p className="text-xs font-medium text-cork-cream">
                          Shirt {unitIndex + 1}
                        </p>
                      ) : null}
                      <div>
                        <p className="mb-2 text-xs text-cork-blush">Color</p>
                        <div className="flex flex-wrap gap-2">
                          {product.colors.map((color) => {
                            const selected = unit.colorLabel === color;
                            return (
                              <button
                                key={color}
                                type="button"
                                onClick={() =>
                                  updateUnit(line.id, unit.id, { colorLabel: color })
                                }
                                className={`rounded-md border px-3 py-1.5 text-xs ${
                                  selected
                                    ? "border-cork-coral text-cork-cream"
                                    : "border-white/15 text-cork-blush hover:border-cork-coral/50"
                                }`}
                              >
                                {color}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      <div>
                        <p className="mb-2 text-xs text-cork-blush">Size</p>
                        <div className="flex flex-wrap gap-2">
                          {product.sizes.map((size) => {
                            const selected = unit.size === size;
                            return (
                              <button
                                key={size}
                                type="button"
                                onClick={() => updateUnit(line.id, unit.id, { size })}
                                className={`min-w-10 rounded-md border px-3 py-1.5 text-xs ${
                                  selected
                                    ? "border-cork-coral text-cork-cream"
                                    : "border-white/15 text-cork-blush hover:border-cork-coral/50"
                                }`}
                              >
                                {size}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                <div>
                  <p className="mb-2 text-xs text-cork-blush">Fulfillment</p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => updateLine(line.id, { fulfillment: "pickup" })}
                      className={`rounded-md border px-3 py-1.5 text-xs ${
                        line.fulfillment === "pickup"
                          ? "border-cork-coral text-cork-cream"
                          : "border-white/15 text-cork-blush"
                      }`}
                    >
                      Pickup (free)
                    </button>
                    <button
                      type="button"
                      onClick={() => updateLine(line.id, { fulfillment: "delivery" })}
                      className={`rounded-md border px-3 py-1.5 text-xs ${
                        line.fulfillment === "delivery"
                          ? "border-cork-coral text-cork-cream"
                          : "border-white/15 text-cork-blush"
                      }`}
                    >
                      Delivery ({formatNaira(product.delivery_fee_in_kobo)})
                    </button>
                  </div>
                </div>

                {line.fulfillment === "pickup" && product.pickup_location ? (
                  <p className="rounded-md border border-white/10 bg-cork-plum/40 px-3 py-2 text-xs text-cork-blush">
                    Pickup at {product.pickup_location}
                  </p>
                ) : null}

                {line.fulfillment === "delivery" ? (
                  <div className="grid gap-2.5">
                    <label className="block text-[11px] text-cork-blush">
                      Delivery address
                      <textarea
                        value={line.address}
                        onChange={(e) => updateLine(line.id, { address: e.target.value })}
                        rows={2}
                        className="mt-1 w-full rounded-md border border-white/10 bg-cork-plum/60 px-2.5 py-1.5 text-xs text-cork-cream outline-none focus:border-cork-coral"
                      />
                    </label>
                    <label className="block text-[11px] text-cork-blush">
                      Note (optional)
                      <input
                        value={line.note}
                        onChange={(e) => updateLine(line.id, { note: e.target.value })}
                        placeholder="Landmark or description"
                        className="mt-1 w-full rounded-md border border-white/10 bg-cork-plum/60 px-2.5 py-1.5 text-xs text-cork-cream outline-none focus:border-cork-coral"
                      />
                    </label>
                  </div>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      {availableToAdd.length > 0 ? (
        <div className="space-y-3">
          {!pickingDesign ? (
            <button
              type="button"
              onClick={() => setPickingDesign(true)}
              className="inline-flex items-center gap-2 text-sm text-cork-blush hover:text-cork-coral"
            >
              <Plus className="size-4" />
              Add another design
            </button>
          ) : (
            <div className="space-y-3 rounded-xl border border-white/10 bg-cork-plum-light/20 p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm text-cork-cream">Choose a design</p>
                <button
                  type="button"
                  onClick={() => setPickingDesign(false)}
                  className="text-xs text-cork-blush hover:text-cork-coral"
                >
                  Cancel
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {availableToAdd.map((product) => (
                  <button
                    key={product.id}
                    type="button"
                    onClick={() => addDesign(product)}
                    className="rounded-md border border-white/15 px-3 py-1.5 text-sm text-cork-blush hover:border-cork-coral hover:text-cork-cream"
                  >
                    {product.name}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-4 border-t border-white/10 pt-5">
        <div className="text-cork-cream">
          <p>
            Total <span className="text-cork-coral">{formatNaira(totalKobo)}</span>
          </p>
          <p className="mt-1 text-xs text-cork-blush">
            {totalUnits} shirt{totalUnits === 1 ? "" : "s"}
          </p>
        </div>
        <button
          type="submit"
          disabled={isSubmitting}
          className="inline-flex items-center gap-2 rounded-md bg-cork-coral px-5 py-2.5 text-sm font-medium text-cork-plum disabled:opacity-60"
        >
          {isSubmitting ? <Loader2 className="size-4 animate-spin" /> : null}
          Continue to payment
        </button>
      </div>
    </form>
  );
}
