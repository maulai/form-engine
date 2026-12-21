import { describe, expect, test } from "vitest";
import { z } from "zod";
import { createController, type ErrorAdapter } from "../src/core";
import { form, kinds } from "./kit";

const schema = z.object({ name: z.string().min(1), note: z.string() });
type Values = z.infer<typeof schema>;
const blank: Values = { name: "", note: "" };

const define = (afterSubmit?: "close" | "reset" | "keep") =>
  form(schema, (f) => ({
    ...(afterSubmit && { afterSubmit }),
    defaults: (value: Values | undefined) => value ?? blank,
    panels: [
      { name: "Main", sections: [{ fields: { name: f.text("Name") } }] },
      { name: "More", sections: [{ fields: { note: f.text("Note") } }] },
    ],
  }));

/** Let async validation run until `done` holds. */
async function until(done: () => boolean) {
  for (let i = 0; i < 50 && !done(); i++) await new Promise((r) => setTimeout(r, 0));
  expect(done()).toBe(true);
}

/** A promise resolved from outside: an action still running. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe("after a successful save", () => {
  test("the saved values are the baseline; `reset` reopens with the defaults", async () => {
    for (const after of [undefined, "close", "keep"] as const) {
      const c = createController({ definition: define(after), kinds, action: async () => "ok" });
      c.open();
      c.change("name", "Ada");
      expect(c.isDirty()).toBe(true);
      expect((await c.submit()).status).toBe("success");
      expect(c.isDirty()).toBe(false);
      expect(c.store.getState().values).toEqual({ name: "Ada", note: "" });
    }
    const reset = createController({ definition: define("reset"), kinds, action: async () => "ok" });
    reset.open();
    reset.change("name", "Ada");
    await reset.submit();
    expect(reset.isDirty()).toBe(false);
    expect(reset.store.getState().values).toEqual(blank);
  });

  test("changes made while saving stay dirty", async () => {
    const running = deferred<string>();
    const c = createController({ definition: define(), kinds, action: () => running.promise });
    c.open();
    c.change("name", "Ada");
    const saving = c.submit();
    c.change("note", "typed while saving");
    running.resolve("ok");
    expect((await saving).status).toBe("success");
    expect(c.isDirty()).toBe(true);
    expect(c.store.isDirty("name")).toBe(false);
    expect(c.store.isDirty("note")).toBe(true);
  });

  test("a save that waited behind another: each success rebases to what it sent", async () => {
    const runs: ((value: string) => void)[] = [];
    const action = () => new Promise<string>((resolve) => runs.push(resolve));
    const c = createController({ definition: define(), kinds, action });
    c.open();
    c.change("name", "A");
    const first = c.submit();
    c.change("name", "B");
    // - waits until the first save settles (autosave typing does the same)
    const second = c.submit();
    await until(() => runs.length === 1);
    runs[0]!("ok");
    expect((await first).status).toBe("success");
    // - the first save sent "A": "B" is not saved yet
    expect(c.isDirty()).toBe(true);
    await until(() => runs.length === 2);
    runs[1]!("ok");
    expect((await second).status).toBe("success");
    expect(c.isDirty()).toBe(false);
  });

  test("a confirmed retry: what the submit sent is the baseline", async () => {
    const errors: ErrorAdapter = () => ({ confirm: { message: "Sure?" } });
    let confirmed = false;
    const c = createController({
      definition: form(schema, (f) => ({
        defaults: () => blank,
        confirm: { retry: (data) => data },
        sections: [{ fields: { name: f.text("Name"), note: f.text("Note") } }],
      })),
      kinds,
      errors,
      action: () => {
        if (!confirmed) {
          confirmed = true;
          throw new Error("confirm");
        }
        return "ok";
      },
    });
    c.open();
    c.change("name", "Ada");
    expect((await c.submit()).status).toBe("confirm");
    c.store.set("note", "changed before confirming");
    expect((await c.confirm()).status).toBe("success");
    expect(c.store.isDirty("name")).toBe(false);
    expect(c.store.isDirty("note")).toBe(true);
  });

  test("`reset` goes back to the saved values, not to the opened record", async () => {
    const c = createController({ definition: define("keep"), kinds, action: async () => "ok" });
    c.open({ value: { name: "Old", note: "" } });
    c.change("name", "Saved");
    await c.submit();
    c.change("name", "Draft");
    c.change("note", "Draft note");
    c.reset("note");
    expect(c.store.getState().values).toEqual({ name: "Draft", note: "" });
    c.reset();
    expect(c.store.getState().values).toEqual({ name: "Saved", note: "" });
    expect(c.isDirty()).toBe(false);
  });
});

describe("refresh", () => {
  test("a refetched record equal to the shown values keeps the session", async () => {
    const c = createController({ definition: define("keep"), kinds, action: async () => "ok" });
    c.open({ value: { name: "Old", note: "" } });
    c.setPanel(1);
    c.change("note", "Saved");
    await c.submit();
    const before = c.store.getState();
    c.refresh({ value: { name: "Old", note: "Saved" } });
    // - nothing reloaded: same values object, same panel, the record in the arguments is the new one
    expect(c.store.getState().values).toBe(before.values);
    expect(c.getState().activePanel).toBe(1);
    expect(c.args().value).toEqual({ name: "Old", note: "Saved" });
  });

  test("a record that differs reloads, keeping the active panel", async () => {
    const c = createController({ definition: define("keep"), kinds, action: async () => "ok" });
    c.open({ value: { name: "Old", note: "" } });
    c.setPanel(1);
    c.change("note", " Saved ");
    await c.submit();
    // - the server trimmed the note
    c.refresh({ value: { name: "Old", note: "Saved" } });
    expect(c.store.getState().values).toEqual({ name: "Old", note: "Saved" });
    expect(c.getState().activePanel).toBe(1);
    expect(c.isDirty()).toBe(false);
  });
});

describe("bulk after a successful save", () => {
  const sku = z.object({ name: z.string(), price: z.number().nullable() });
  type Sku = z.infer<typeof sku>;
  const definition = form(sku, (f) => ({
    afterSubmit: "keep",
    defaults: (value: Sku | undefined) => value ?? { name: "", price: null },
    sections: [{ fields: { name: f.text("Name"), price: f.number("Price") } }],
  }));
  const records: Sku[] = [
    { name: "Apple", price: 1 },
    { name: "Pear", price: 2 },
  ];

  test("the sent units agree across the records and are no longer set", async () => {
    const c = createController({ definition, kinds, action: async () => "ok" });
    c.open({ records });
    expect([...c.getState().bulk!.mixed.keys()]).toEqual(["name", "price"]);
    c.change("price", 5);
    expect(c.isDirty()).toBe(true);
    await c.submit();
    expect(c.isDirty()).toBe(false);
    expect([...c.getState().bulk!.mixed.keys()]).toEqual(["name"]);
    expect([...c.getState().bulk!.set]).toEqual([]);
    // - back to the saved state: the price stays
    c.change("price", 7);
    c.reset();
    expect(c.store.getState().values).toEqual({ name: "", price: 5 });
  });

  test("a unit changed again while saving stays set", async () => {
    const running = deferred<string>();
    const c = createController({ definition, kinds, action: () => running.promise });
    c.open({ records });
    c.change("price", 5);
    const saving = c.submit();
    c.change("price", 6);
    running.resolve("ok");
    await saving;
    expect([...c.getState().bulk!.set]).toEqual(["price"]);
    expect(c.isDirty()).toBe(true);
  });
});
