import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { app } from "../../../app.js";
import { prisma } from "../../../shared/db/prisma.js";
import { CSRF_HEADER_NAME } from "../../../shared/middleware/csrf.js";
import { COMMERCE_SETTINGS_ID } from "../../pricing/pricing.constants.js";
import { CART_ERROR_CODES } from "../cart.errors.js";

const cartPath = "/api/storefront/cart";
const productSlug = "cart-version-test-mug";
const customerEmail = "cart.version.customer@example.com";

type CartBody = { cart: { version: number; items: { quantity: number }[] } };

async function removeFixtures() {
  await prisma.user.deleteMany({ where: { email: customerEmail } });
  await prisma.product.deleteMany({ where: { slug: productSlug } });
}

async function ensurePricingSettings() {
  await prisma.commerceCurrency.upsert({
    where: { code: "USD" },
    update: { minorUnitDigits: 2, isEnabled: true },
    create: { code: "USD", minorUnitDigits: 2, isEnabled: true },
  });
  await prisma.commerceSettings.upsert({
    where: { id: COMMERCE_SETTINGS_ID },
    update: { baseCurrencyCode: "USD", rateTtlMinutes: 1440 },
    create: { id: COMMERCE_SETTINGS_ID, baseCurrencyCode: "USD", rateTtlMinutes: 1440 },
  });
}

/** Creates one mug with 10 in stock at 12.00 USD, and returns its variant ID. */
async function createVariant() {
  const product = await prisma.product.create({
    data: {
      name: "Cart Version Test Mug",
      slug: productSlug,
      description: "Created by the cart version tests.",
      variants: {
        create: {
          name: "White",
          sku: "CART-VERSION-TEST-MUG",
          stock: 10,
          prices: { create: { currencyCode: "USD", amountMinor: 1200 } },
        },
      },
    },
    include: { variants: true },
  });

  return product.variants[0].id;
}

async function createCustomerAgent() {
  const agent = request.agent(app);
  await agent
    .post("/api/auth/register")
    .send({ email: customerEmail, name: "Version Customer", password: "CartPass123!" })
    .expect(201);
  const token = await agent.get("/api/auth/csrf-token").expect(200);

  return { agent, csrfToken: token.body.csrfToken as string };
}

describe("cart versions", () => {
  let variantId: string;
  let agent: ReturnType<typeof request.agent>;
  let csrfToken: string;

  /** Sets the variant's absolute quantity, with an If-Match header when one is given. */
  function put(quantity: number, ifMatch?: string) {
    const write = agent.put(`${cartPath}/items/${variantId}`).set(CSRF_HEADER_NAME, csrfToken);
    return (ifMatch === undefined ? write : write.set("If-Match", ifMatch)).send({ quantity });
  }

  function remove(ifMatch?: string) {
    const write = agent.delete(`${cartPath}/items/${variantId}`).set(CSRF_HEADER_NAME, csrfToken);
    return ifMatch === undefined ? write : write.set("If-Match", ifMatch);
  }

  async function readCart() {
    const response = await agent.get(cartPath).expect(200);
    return (response.body as CartBody).cart;
  }

  beforeEach(async () => {
    await removeFixtures();
    await ensurePricingSettings();
    variantId = await createVariant();
    ({ agent, csrfToken } = await createCustomerAgent());
  });

  afterAll(removeFixtures);

  it("starts at version 0, sends it as the ETag, and keeps the cart out of caches", async () => {
    const response = await agent.get(cartPath).expect(200);

    expect(response.body.cart.version).toBe(0);
    expect(response.headers.etag).toBe('"0"');
    expect(response.headers["cache-control"]).toBe("no-store");
  });

  it("raises the version only when the items change", async () => {
    const created = await put(1).expect(201);
    expect(created.body.cart.version).toBe(1);
    expect(created.headers.etag).toBe('"1"');

    // The same quantity again changes nothing.
    expect((await put(1).expect(200)).body.cart.version).toBe(1);

    expect((await put(3).expect(200)).body.cart.version).toBe(2);

    const removed = await remove().expect(200);
    expect(removed.body.cart.version).toBe(3);
    expect(removed.headers.etag).toBe('"3"');

    // Removing an item that is already gone changes nothing.
    expect((await remove().expect(200)).body.cart.version).toBe(3);
  });

  it("saves a write whose If-Match matches the current version", async () => {
    const first = await put(2, '"0"').expect(201);
    const second = await put(4, '"1"').expect(200);

    expect(first.body.cart).toMatchObject({ version: 1, items: [{ quantity: 2 }] });
    expect(second.body.cart).toMatchObject({ version: 2, items: [{ quantity: 4 }] });
  });

  it("rejects a write based on an older version and changes nothing", async () => {
    await put(2, '"0"').expect(201);

    // Another tab read version 0 and now tries to save 0 + 3.
    const stale = await put(3, '"0"').expect(412);

    expect(stale.body.error.code).toBe(CART_ERROR_CODES.VERSION_CONFLICT);
    expect(await readCart()).toMatchObject({ version: 1, items: [{ quantity: 2 }] });
  });

  it("checks the version before the stock", async () => {
    await put(2, '"0"').expect(201);

    // 99 is above the stock of 10, but the client based it on an old cart, so 412 explains the real problem.
    const stale = await put(99, '"0"').expect(412);

    expect(stale.body.error.code).toBe(CART_ERROR_CODES.VERSION_CONFLICT);
  });

  it("checks the version on removal too", async () => {
    await put(2).expect(201);

    await remove('"0"').expect(412);
    expect((await readCart()).items).toHaveLength(1);

    const removed = await remove('"1"').expect(200);
    expect(removed.body.cart).toMatchObject({ version: 2, items: [] });
  });

  it("accepts *", async () => {
    await put(2, "*").expect(201);
    expect((await readCart()).items[0].quantity).toBe(2);
  });

  it.each([
    ["a version without quotes", "0"],
    ["a weak tag", 'W/"0"'],
    ["a list of tags", '"0", "1"'],
  ])("rejects %s with 400", async (_name, ifMatch) => {
    const response = await put(2, ifMatch).expect(400);

    expect(response.body.error.code).toBe(CART_ERROR_CODES.INVALID_PRECONDITION);
    expect(await prisma.cart.count({ where: { user: { email: customerEmail } } })).toBe(0);
  });

  it("lets only one of two writes based on the same version succeed", async () => {
    await put(1).expect(201);

    const responses = await Promise.all([put(3, '"1"'), put(4, '"1"')]);
    const statuses = responses.map(({ status }) => status).sort();
    const winner = responses.find(({ status }) => status === 200)!;

    expect(statuses).toEqual([200, 412]);
    expect(await readCart()).toMatchObject({ version: 2, items: [{ quantity: winner.body.cart.items[0].quantity }] });
  });

  it("lets only one of two first items create the cart", async () => {
    const responses = await Promise.all([put(1, '"0"'), put(2, '"0"')]);
    const statuses = responses.map(({ status }) => status).sort();

    expect(statuses).toEqual([201, 412]);
    expect((await readCart()).version).toBe(1);
  });

  it("sends the full cart even when If-None-Match matches its version", async () => {
    await put(1).expect(201);

    const response = await agent.get(cartPath).set("If-None-Match", '"1"').expect(200);

    expect((response.body as CartBody).cart.items).toHaveLength(1);
  });
});
