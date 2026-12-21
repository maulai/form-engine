import type { Args, Dyn, DynContent, Tone } from "./args";
import { entries, type Entry, type FieldMap, type Rows } from "./factory";
import type { RowTools } from "./field";
import type { Path, PathValue } from "./path";

/** Section or panel condition: a path that must be present, or a predicate. */
export type When<T, A> = Path<T> | ((args: A) => boolean);

export interface Section<T, A> {
  readonly name?: Dyn<string | undefined, A>;
  readonly description?: Dyn<string | undefined, A>;
  readonly if?: When<T, A>;
  /** Optional: a section may hold only content (`before` / `after`). */
  readonly fields?: FieldMap<T>;
  /** Content above / below the fields (notes, totals, previews). */
  readonly before?: DynContent<A>;
  readonly after?: DynContent<A>;
}

/** State of a panel, shown next to its navigation entry. */
export type PanelStatus =
  | "complete"
  | "incomplete"
  | "empty"
  | { readonly state: "complete" | "incomplete" | "empty"; readonly hint?: string; readonly tone?: Tone };

/** A page of a large form; panels turn the sidebar into navigation. */
export interface Panel<T, A> {
  readonly name: string;
  readonly if?: When<T, A>;
  readonly status?: (args: A) => PanelStatus | undefined;
  readonly sections: readonly Section<T, A>[];
}

/**
 * A page per row of a list: every row of `list` is an entry in the navigation.
 * - `list`: `f.rows("path", (r) => ({ … }), options)`; its columns are the fields of each row's
 *   panel (row-relative, like a list's cells); `add`, `sortable`, `removable` act in the navigation.
 * - `name`: the entry of a row.
 */
export interface ListPanel<T, A> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly list: Rows<any, any, any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly name: (args: A & { readonly row: any; readonly index: number }) => string;
  readonly if?: When<T, A>;
}

export type Size = "sm" | "md" | "lg" | "xl";

export interface SubmitSpec<A> {
  readonly label?: Dyn<string | undefined, A>;
  /** Label while the action runs ("Sending …"); default: the kit's. */
  readonly pending?: Dyn<string | undefined, A>;
  /** Label right after a success ("Sent"); default: the kit's. */
  readonly done?: Dyn<string | undefined, A>;
  /** Kit-specific icon, opaque to the engine. */
  readonly icon?: unknown;
  readonly destructive?: boolean;
  /**
   * Block submitting (nothing to save yet); a string says why.
   * - Blocks the button and Ctrl+Enter; autosave is not affected.
   */
  readonly disabled?: (args: A) => boolean | string | undefined;
}

/** Deep partial for defaults: anything not given comes from the schema's empty values. */
export type DeepPartial<T> = T extends readonly (infer E)[]
  ? readonly DeepPartial<E>[]
  : T extends Date | Blob | ((...args: never[]) => unknown)
    ? T
    : T extends object
      ? { [K in keyof T]?: DeepPartial<T[K]> }
      : T;

/** Values on open. `value` is the record when editing, `undefined` when creating. */
export type DefaultsFn<V, T, C, P> = (value: V | undefined, args: { readonly ctx: C; readonly props: P }) => DeepPartial<T>;

/** Map validated values to the action input; `null`/`undefined` cancels the submit. */
export type ToInputFn<O, I, T, C, P, V = unknown> = (data: O, args: Args<T, C, P, V>) => I | null | undefined;

/**
 * A form-level reaction: when the user changes a value at one of `on` (or below it), `run`.
 * - `set` and `rows` write absolute paths; the writes are not user changes (no effects cascade).
 * - Remove rows with `rows.remove`: `set` on a list keeps row identity by position only.
 */
export interface EffectSpec<T, A> {
  readonly on: readonly Path<T>[];
  readonly run: (
    tools: A & { readonly set: <K extends Path<T>>(path: K, value: PathValue<T, K>) => void; readonly rows: RowTools<T> },
  ) => void | Promise<void>;
}

/**
 * How this form answers a server's request to confirm (the error adapter reports it).
 * - `retry`: the validated values for the second attempt, e.g. with the form's override flag set;
 *   they go through `toInput` again.
 * - Without `confirm` in the spec, a confirm request shows as an ordinary error.
 */
export interface ConfirmSpec<O, A> {
  readonly retry: (data: O, args: A) => O;
  readonly title?: Dyn<string | undefined, A>;
  /** Label of the confirm button. */
  readonly action?: Dyn<string | undefined, A>;
}

/**
 * Everything of a spec except `defaults` and `toInput`.
 * - Those two are captured separately by `define`: they carry the record and input types.
 */
interface SpecCore<T, C, P, O = unknown, V = unknown> {
  readonly title?: Dyn<string | undefined, Args<T, C, P, V>>;
  readonly description?: Dyn<string | undefined, Args<T, C, P, V>>;
  /** Overrides the size the kit derives from the content. */
  readonly size?: Size;
  readonly submit?: SubmitSpec<Args<T, C, P, V>>;
  /** Save on change instead of a submit button; number = debounce in ms. */
  readonly autosave?: boolean | number;
  /** After a successful submit: close a dialog (default), reset to defaults, or keep. */
  readonly afterSubmit?: "close" | "reset" | "keep";
  readonly confirm?: ConfirmSpec<O, Args<T, C, P, V>>;
  /**
   * Reactions to user changes at any of `on` (or below them): recompute one value from others.
   * - Run after the changed field's own `onChange`; never on programmatic sets.
   * - Also when the engine picks a choice's only option (see `onChange`).
   */
  readonly effects?: readonly EffectSpec<T, Args<T, C, P, V>>[];
}

/** Spec without `defaults`/`toInput`: either sections or panels. */
export type SpecLayout<T, C, P, O = unknown, V = unknown> = SpecCore<T, C, P, O, V> &
  (
    | { readonly sections: readonly Section<T, Args<T, C, P, V>>[]; readonly panels?: never }
    | { readonly panels: readonly (Panel<T, Args<T, C, P, V>> | ListPanel<T, Args<T, C, P, V>>)[]; readonly sections?: never }
  );

/**
 * A complete spec.
 * - `T`: values (schema input), `O`: validated output, `V`: record being edited,
 *   `I`: what the action receives (default `O`), `C`/`P`: context and props
 */
export type FormSpec<T, O, V, I, C, P> = SpecLayout<T, C, P, O, V> & {
  readonly defaults?: DefaultsFn<V, T, C, P>;
  readonly toInput?: ToInputFn<O, I, T, C, P, V>;
};

// ── normalized (runtime) ─────────────────────────────────────────────────────

export interface SectionData {
  readonly name?: Dyn<string, never>;
  readonly description?: Dyn<string, never>;
  readonly if?: string | ((args: never) => boolean);
  readonly fields: readonly Entry[];
  readonly before?: DynContent<never>;
  readonly after?: DynContent<never>;
}

export interface PanelData {
  readonly name: string;
  readonly if?: string | ((args: never) => boolean);
  readonly status?: (args: never) => PanelStatus | undefined;
  readonly sections: readonly SectionData[];
  /** A panel per row of this list (`ListPanel`); `sections` is then empty. */
  readonly list?: ListPanelData;
}

export interface ListPanelData {
  readonly path: string;
  /** The list's `.label()`: the heading of its group in the navigation. */
  readonly label?: string;
  readonly columns: readonly Entry[];
  readonly options: Record<string, unknown>;
  readonly name: (args: never) => string;
}

/** The spec as the runtime reads it: always panels (a form without panels has one). */
export interface SpecData extends SpecCore<never, never, never, never, never> {
  readonly defaults?: DefaultsFn<never, never, never, never>;
  readonly toInput?: ToInputFn<never, unknown, never, never, never>;
  readonly panels: readonly PanelData[];
  /** - `false` when the author wrote `sections`: no navigation is rendered */
  readonly navigation: boolean;
}

type AnySection = { name?: unknown; description?: unknown; if?: unknown; fields?: object };

function section(s: AnySection): SectionData {
  return { ...(s as Omit<SectionData, "fields">), fields: entries((s.fields ?? {}) as never) };
}

/** Normalize an authored spec. */
export function normalize(spec: FormSpec<never, never, never, never, never, never>): SpecData {
  const { sections, panels, ...rest } = spec as unknown as {
    sections?: AnySection[];
    panels?: AnyPanel[];
  };
  if (panels) return { ...rest, navigation: true, panels: panels.map(panel) };
  return { ...rest, navigation: false, panels: [{ name: "", sections: (sections ?? []).map(section) }] };
}

type AnyPanel =
  | (Omit<PanelData, "sections" | "list"> & { sections: AnySection[] })
  | { list: { def: { config: unknown; label?: unknown } }; name: (args: never) => string; if?: PanelData["if"] };

function panel(p: AnyPanel): PanelData {
  if (!("list" in p)) return { ...p, sections: p.sections.map(section) };
  const config = p.list.def.config as { path?: string; columns: Entry[]; options: Record<string, unknown> };
  if (!config.path) throw new Error('form-engine: a list panel needs its path, f.rows("path", …)');
  const label = p.list.def.label;
  return {
    name: "",
    ...(p.if !== undefined && { if: p.if }),
    sections: [],
    list: { path: config.path, ...(typeof label === "string" && { label }), columns: config.columns, options: config.options, name: p.name },
  };
}

/**
 * Values when a form opens.
 * - `defaults(value, …)` when given, else the record itself, else `{}`.
 * - Fixed values are applied afterwards by the session.
 */
export function initialValues(spec: SpecData, input: { value?: unknown; ctx?: unknown; props?: unknown }): unknown {
  if (spec.defaults) {
    return (spec.defaults as unknown as (value: unknown, args: { ctx: unknown; props: unknown }) => unknown)(input.value, {
      ctx: input.ctx,
      props: input.props,
    });
  }
  return input.value ?? {};
}
