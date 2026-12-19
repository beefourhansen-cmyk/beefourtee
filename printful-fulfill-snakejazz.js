#!/usr/bin/env node
/**
 * Snake Jazz Merch: Stripe Checkout -> Printful Automated Fulfillment Utility
 * Usage:
 *   node printful-fulfill-snakejazz.js           # Creates Printful DRAFT orders for any new paid Stripe sessions
 *   node printful-fulfill-snakejazz.js --confirm # Creates & immediately CONFIRMS Printful orders for shipping!
 */
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

for (const l of fs.readFileSync(path.join(__dirname, ".env"), "utf8").split(/\r?\n/)) {
  const i = l.indexOf("=");
  if (i > 0 && !l.startsWith("#")) {
    process.env[l.slice(0, i).trim()] = l.slice(i + 1).trim().replace(/^["']|["']$/g, "");
  }
}

const STRIPE_KEY = process.env.STRIPE_SECRET_KEY;
const PRINTFUL_KEY = process.env.PRINTFUL_API_KEY;
const PRINTFUL_STORE_ID = process.env.PRINTFUL_STORE_ID || "18979212";
const CONFIRM = process.argv.includes("--confirm");
const LEDGER = path.join(__dirname, "snakejazz-fulfilled.json");

// Printful Catalog Variant IDs
const VARIANTS = {
  // Bella+Canvas 3001 Unisex Short Sleeve Tee — Black
  tee: { S: 4016, M: 4017, L: 4018, XL: 4019, "2XL": 4020 },
  // Gildan 18500 Unisex Heavy Blend Hoodie — Black
  hoodie: { S: 5530, M: 5531, L: 5532, XL: 5533, "2XL": 5534 },
  // White Glossy Mug 11oz
  mug: { DEFAULT: 1320 },
  // Kiss-Cut Stickers 4x4 in
  sticker: { DEFAULT: 10164 },
};

function loadLedger() {
  return fs.existsSync(LEDGER) ? JSON.parse(fs.readFileSync(LEDGER, "utf8")) : {};
}

async function run() {
  const ledger = loadLedger();
  const res = await fetch("https://api.stripe.com/v1/checkout/sessions?limit=50", {
    headers: { Authorization: `Bearer ${STRIPE_KEY}` }
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || "Stripe error");

  let created = 0;
  for (const s of data.data || []) {
    const ref = s.client_reference_id || "";
    if (!ref.startsWith("sj_") || s.payment_status !== "paid" || ledger[s.id]) continue;

    const m = ref.match(/^sj_(.+)_(tee|hoodie|mug|sticker|bundle30)$/);
    if (!m) {
      console.log(`Skipping unrecognized client_reference_id: ${ref}`);
      continue;
    }
    const [, slug, prod] = m;
    const sizeField = (s.custom_fields || []).find((f) => f.key === "size");
    const size = sizeField?.dropdown?.value || "L";
    const printUrl = `https://beefourtees.shop/snake-jazz/print/${slug}.png`;
    const ship = s.collected_information?.shipping_details || s.shipping_details || s.customer_details || {};
    const addr = ship.address || {};

    const items = prod === "bundle30"
      ? [
          {
            variant_id: VARIANTS.mug.DEFAULT,
            quantity: 1,
            name: `Snake Jazz ${slug} (11oz Mug — Holiday Bundle)`,
            files: [{ type: "default", url: printUrl }]
          },
          {
            variant_id: VARIANTS.sticker.DEFAULT,
            quantity: 1,
            name: `Snake Jazz ${slug} (4x4 Sticker — Holiday Bundle)`,
            files: [{ type: "default", url: printUrl }]
          }
        ]
      : [{
          variant_id: prod === "tee" || prod === "hoodie" ? (VARIANTS[prod][size] || VARIANTS[prod].L) : VARIANTS[prod].DEFAULT,
          quantity: 1,
          name: `Snake Jazz ${slug} (${prod}${prod === "tee" || prod === "hoodie" ? " " + size : ""})`,
          files: [{ type: "default", url: printUrl }]
        }];

    const pfPayload = {
      external_id: s.id.slice(-32),
      recipient: {
        name: ship.name || s.customer_details?.name || "Snake Jazz Fan",
        address1: addr.line1 || "",
        address2: addr.line2 && addr.line2 !== addr.line1 ? addr.line2 : "",
        city: addr.city || "",
        state_code: addr.state || "",
        country_code: addr.country || "US",
        zip: addr.postal_code || "",
        email: s.customer_details?.email || ""
      },
      items
    };

    const pfUrl = `https://api.printful.com/orders${CONFIRM ? "?confirm=true" : ""}`;
    const pfRes = await fetch(pfUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${PRINTFUL_KEY}`,
        "Content-Type": "application/json",
        "X-PF-Store-Id": PRINTFUL_STORE_ID
      },
      body: JSON.stringify(pfPayload)
    });
    const pfData = await pfRes.json();
    const amt = ((s.amount_total || 0) / 100).toFixed(2);
    console.log(`Order ${s.id} (${ref}, $${amt}, size=${size}) -> Printful HTTP ${pfRes.status}:`, pfData.result?.id || pfData.error?.message || pfData);
    if (pfRes.ok) {
      ledger[s.id] = { timestamp: new Date().toISOString(), ref, size, amountUsd: Number(amt), printfulOrderId: pfData.result?.id, confirmed: CONFIRM };
      fs.writeFileSync(LEDGER, JSON.stringify(ledger, null, 2));
      created++;
      try {
        const msg = `$${amt} USD | ${slug} (${prod}) -> ${addr.city || "Customer"} | Printful #${pfData.result?.id} (${CONFIRM ? "SHIPPING" : "DRAFT"})`;
        const script = `display notification "${msg.replace(/"/g, '\\"')}" with title "SNAKE JAZZ MERCH SALE!" sound name "Glass"`;
        execFileSync("osascript", ["-e", script]);
      } catch (_) {}
    }
  }
  console.log(`Done. New Printful orders submitted: ${created}`);
}

run().catch((e) => { console.error(e); process.exit(1); });
