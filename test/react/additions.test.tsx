// @vitest-environment happy-dom
// Behaviour added after the first release: picker lists, data hooks, `.inherits()`, bulk editing.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { loadFailed, unavailable } from "../../src/core";
import { form } from "./html-kit";

afterEach(cleanup);

const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;

describe("add button of a list", () => {
  const lines = z.object({ lines: z.array(z.object({ title: z.string() })) });
  const fruits = ["Apple", "Pear"];

  const PickerOnly = form(lines)
    .context(() => ({ fruits }))
    .define((f) => ({
      defaults: () => ({ lines: [] }),
      sections: [
        {
          fields: {
            lines: f.rows((r) => ({ title: r.text("Title") }), {
              picker: f.picker({ items: ({ ctx }) => ctx.fruits, key: (x) => x, label: (x) => x, toRow: (x) => ({ title: x }) }),
            }),
          },
        },
      ],
    }));

  const PickerWithAdd = form(lines)
    .context(() => ({ fruits }))
    .define((f) => ({
      defaults: () => ({ lines: [] }),
      sections: [
        {
          fields: {
            lines: f.rows((r) => ({ title: r.text("Title") }), {
              add: "Free line",
              picker: f.picker({ items: ({ ctx }) => ctx.fruits, key: (x) => x, label: (x) => x, toRow: (x) => ({ title: x }) }),
            }),
          },
        },
      ],
    }));

  const Plain = form(lines, (f) => ({
    defaults: () => ({ lines: [] }),
    sections: [{ fields: { lines: f.rows((r) => ({ title: r.text("Title") })) } }],
  }));

  test("a list with a picker and no `add` adds rows through the picker only", () => {
    render(<PickerOnly inline action={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "Pear" }));
    expect(input("Title").value).toBe("Pear");
  });

  test("an explicit `add` shows its button next to the picker", () => {
    render(<PickerWithAdd inline action={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Free line" }));
    expect(input("Title").value).toBe("");
  });

  test("a list without a picker keeps the default add button", () => {
    render(<Plain inline action={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getAllByLabelText("Title")).toHaveLength(1);
  });
});

describe("data hooks", () => {
  const named = z.object({ name: z.string() });

  test("`.load`: null creates, undefined loads, a record edits", () => {
    let arrive: (record: { name: string }) => void = () => {};
    const Edit = form(named)
      .value<{ id: string }>()
      .load(({ value }) => {
        const [record, setRecord] = useState<{ name: string }>();
        arrive = setRecord;
        if (!value) return null;
        return record;
      })
      .define((f) => ({
        defaults: (record) => ({ name: record?.name ?? "" }),
        sections: [{ fields: { name: f.text("Name") } }],
      }));

    const created = render(<Edit inline action={vi.fn()} />);
    expect(screen.queryByRole("status")).toBeNull();
    expect(input("Name").value).toBe("");
    created.unmount();

    render(<Edit inline value={{ id: "1" }} action={vi.fn()} />);
    expect(screen.getByRole("status").textContent).toBe("Loading");
    act(() => arrive({ name: "Ada" }));
    expect(input("Name").value).toBe("Ada");
  });

  test("`loadFailed` shows the error instead of the fields; without `LoadError` as a summary", () => {
    const Failing = form(named)
      .context(() => loadFailed(new Error("Server down")))
      .define((f) => ({ defaults: () => ({ name: "" }), sections: [{ fields: { name: f.text("Name") } }] }));
    render(<Failing inline action={vi.fn()} />);
    expect(screen.getByRole("list", { name: "summary" }).textContent).toBe("Server down");
    expect(screen.queryByLabelText("Name")).toBeNull();
  });

  test("`unavailable` shows its content instead of the fields", () => {
    const Blocked = form(named)
      .context(() => unavailable(<p>Connect an account first</p>))
      .define((f) => ({ defaults: () => ({ name: "" }), sections: [{ fields: { name: f.text("Name") } }] }));
    render(<Blocked inline action={vi.fn()} />);
    expect(screen.getByText("Connect an account first")).toBeTruthy();
    expect(screen.queryByLabelText("Name")).toBeNull();
  });
});

describe(".inherits()", () => {
  const Note = form(z.object({ note: z.string() }))
    .context(() => ({ template: "From the template" }))
    .define((f) => ({
      defaults: () => ({ note: "" }),
      sections: [{ fields: { note: f.text("Note").inherits(({ ctx }) => ctx.template) } }],
    }));

  test("empty shows what applies; override edits, reset empties again", async () => {
    const action = vi.fn(async (v: { note: string }) => v);
    render(<Note inline action={action} />);
    expect(screen.getByText("From the template")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Override" }));
    fireEvent.change(input("Note"), { target: { value: "Own text" } });
    expect(screen.queryByText("From the template")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Use inherited" }));
    expect(screen.getByText("From the template")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Override" }));
    fireEvent.change(input("Note"), { target: { value: "Own text" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(action).toHaveBeenCalledOnce());
    expect(action.mock.calls[0]?.[0]).toEqual({ note: "Own text" });
  });
});

describe("bulk editing", () => {
  const sku = z.object({ name: z.string().min(1), price: z.number().nullable() });
  type Sku = z.infer<typeof sku>;
  const Sku = form(sku, (f) => ({
    defaults: (value: Sku | undefined) => value ?? { name: "", price: null },
    sections: [{ fields: { name: f.text("Name"), price: f.number("Price") } }],
  }));
  const records: Sku[] = [
    { name: "Apple", price: 2 },
    { name: "Pear", price: 2 },
    { name: "Plum", price: 2 },
  ];
  const stateOf = (label: string) => document.querySelector(`[data-bulk="${input(label).id}"]`)?.getAttribute("data-state");

  test("shared values show, differing ones start empty; only what the user sets is validated and sent", async () => {
    const action = vi.fn();
    render(<Sku.Bulk inline records={records} action={action} />);
    expect(input("Name").value).toBe("");
    expect(stateOf("Name")).toBe("mixed");
    expect(screen.getByText("3 values")).toBeTruthy();
    expect(input("Price").value).toBe("2");
    expect(stateOf("Price")).toBe("same");

    fireEvent.change(input("Price"), { target: { value: "5" } });
    expect(stateOf("Price")).toBe("set");

    // - the empty mixed name does not block: each record keeps its own
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(action).toHaveBeenCalledOnce());
    expect(action.mock.calls[0]?.[0]).toEqual({ records, changes: { price: 5 }, paths: ["price"] });
  });

  test("a set value can go back to every record's own", () => {
    render(<Sku.Bulk inline records={records} action={vi.fn()} />);
    fireEvent.change(input("Name"), { target: { value: "Fruit" } });
    expect(stateOf("Name")).toBe("set");
    fireEvent.click(screen.getByRole("button", { name: "Reset Name" }));
    expect(stateOf("Name")).toBe("mixed");
    expect(input("Name").value).toBe("");
  });
});
