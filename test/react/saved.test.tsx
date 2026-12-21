// @vitest-environment happy-dom
// After a successful save the saved values are the baseline: no leave-page prompt, no "discard?".
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { form } from "./html-kit";

afterEach(cleanup);

const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) => fireEvent.change(input(label), { target: { value } });
/** What the browser does before leaving the page: `true` when the page asks to stay. */
const leaveBlocked = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

const login = z.object({ name: z.string().min(1) });
type Login = z.infer<typeof login>;

describe("leave-page prompt", () => {
  const Login = form(login, (f) => ({ defaults: () => ({ name: "" }), sections: [{ fields: { name: f.text("Name") } }] }));

  test("an inline form that navigates in `onSuccess` leaves without a prompt", async () => {
    let blockedOnLeave: boolean | undefined;
    render(<Login inline action={vi.fn(async () => "ok")} onSuccess={() => (blockedOnLeave = leaveBlocked())} />);
    type("Name", "Ada");
    expect(leaveBlocked()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(blockedOnLeave).toBe(false));
    expect(leaveBlocked()).toBe(false);
  });

  test("what was typed while saving still asks", async () => {
    let finish: (value: string) => void = () => {};
    const action = vi.fn(() => new Promise<string>((resolve) => (finish = resolve)));
    const onSuccess = vi.fn();
    render(<Login inline action={action} onSuccess={onSuccess} />);
    type("Name", "Ada");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(action).toHaveBeenCalledOnce());
    type("Name", "Ada Lovelace");
    finish("ok");
    await waitFor(() => expect(onSuccess).toHaveBeenCalledOnce());
    expect(leaveBlocked()).toBe(true);
  });
});

describe("a dialog that stays open after saving", () => {
  const Kept = form(login, (f) => ({
    title: "Profile",
    afterSubmit: "keep",
    defaults: () => ({ name: "" }),
    sections: [{ fields: { name: f.text("Name") } }],
  }));

  test("closes without asking to discard", async () => {
    const action = vi.fn(async () => "ok");
    render(<Kept trigger={<button type="button">Open</button>} action={action} />);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    type("Name", "Ada");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(action).toHaveBeenCalledOnce());
    await waitFor(() => expect(leaveBlocked()).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("inline: the record refetched after a save", () => {
  const profile = z.object({ name: z.string(), note: z.string() });
  type Profile = z.infer<typeof profile>;
  const Profile = form(profile, (f) => ({
    afterSubmit: "keep",
    defaults: (value: Profile | undefined) => value ?? { name: "", note: "" },
    panels: [
      { name: "Main", sections: [{ fields: { name: f.text("Name") } }] },
      { name: "More", sections: [{ fields: { note: f.text("Note") } }] },
    ],
  }));
  const active = () => screen.getByRole("button", { current: true }).textContent;

  test("comes in without moving the user back to the first panel", async () => {
    const action = vi.fn(async (v: Profile) => v);
    const { rerender } = render(<Profile inline value={{ name: "Ada", note: "" }} action={action} />);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    type("Note", " pending ");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(action).toHaveBeenCalledOnce());
    await waitFor(() => expect(leaveBlocked()).toBe(false));

    // - the same values again (a new object): nothing to reload
    rerender(<Profile inline value={{ name: "Ada", note: " pending " }} action={action} />);
    expect(active()).toBe("More");
    expect(input("Note").value).toBe(" pending ");

    // - the server normalized the note: the form takes it over, on the same panel
    rerender(<Profile inline value={{ name: "Ada", note: "pending" }} action={action} />);
    expect(input("Note").value).toBe("pending");
    expect(active()).toBe("More");
  });

  test("while the user is editing, a refetch does not replace their input", async () => {
    const action = vi.fn(async (v: Profile) => v);
    const { rerender } = render(<Profile inline value={{ name: "Ada", note: "" }} action={action} />);
    type("Name", "Ada L");
    rerender(<Profile inline value={{ name: "Ada (server)", note: "" }} action={action} />);
    expect(input("Name").value).toBe("Ada L");
  });
});
