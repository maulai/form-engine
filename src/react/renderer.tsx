import { createContext, memo, useContext, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import {
  CONTENT_KINDS,
  equal,
  freeValues,
  getPath,
  passes,
  resolve,
  singleOption,
  type Controller,
  type Entry,
  type FieldDef,
  type FieldView,
  type Hint,
  type PanelStatus,
  type Tone,
  type Dyn,
  type RowView,
  type SectionView,
} from "../core";
import { useKindCheck } from "./control";
import { FieldContext, useFormContext } from "./context";
import { useControllerState, useSelector, useStore } from "./hooks";
import type { BulkFieldView, FieldProps, HintView, PanelStatusView, ReadProps } from "./types";

// ── memo ───────────────────────────────────────────────────────────────────

const sameHint = (a: Hint | undefined, b: Hint | undefined) =>
  a === b ||
  (typeof a === "object" && typeof b === "object" && a.text === b.text && a.tone === b.tone && a.tooltip === b.tooltip);

/**
 * Whether a field renders the same.
 * - Shallow on purpose: `content` and `config` by identity (React nodes must never be deep-compared).
 * - The core rebuilds views on every change; this keeps unchanged fields from re-rendering.
 */
export function sameField(a: FieldView, b: FieldView): boolean {
  return (
    a.path === b.path &&
    a.kind === b.kind &&
    a.config === b.config &&
    a.def === b.def &&
    a.label === b.label &&
    sameHint(a.hint, b.hint) &&
    a.placeholder === b.placeholder &&
    a.wide === b.wide &&
    a.readOnly === b.readOnly &&
    Object.is(a.content, b.content) &&
    Object.is(a.inherited, b.inherited) &&
    sameReveals(a.reveals, b.reveals) &&
    a.rowsOptions === b.rowsOptions &&
    sameRows(a.rows, b.rows)
  );
}

const sameReveals = (a: FieldView["reveals"], b: FieldView["reveals"]) =>
  a === b || (a !== undefined && b !== undefined && a.length === b.length && a.every((r, i) => r.path === b[i]!.path && r.label === b[i]!.label));

function sameRows(a: readonly RowView[] | undefined, b: readonly RowView[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((row, i) => {
    const other = b[i]!;
    return row.path === other.path && row.fields.length === other.fields.length && row.fields.every((f, j) => sameField(f, other.fields[j]!));
  });
}

// ── fields ─────────────────────────────────────────────────────────────────

/** One field: frame + input, subscribed to its own value and error only. */
export const FieldHost = memo(function FieldHost({ field }: { field: FieldView }) {
  if (field.kind === "rows") return <RowsHost field={field} />;
  return <FieldFrameHost field={field} />;
}, (a, b) => sameField(a.field, b.field));

function FieldFrameHost({ field }: { field: FieldView }) {
  const { controller, kit, idOf } = useFormContext();
  // - own error and errors below the path (`to.1`, `text.de`): the frame shows the first, the control gets all
  const errors = useStore((s) => errorsAt(s.errors, field.path), equal);
  const error = errors.own ?? Object.values(errors.below)[0];
  const id = idOf(field.path);
  const { FieldFrame } = kit.layout;
  // - a choice with exactly one option is no choice: the engine selected it, show it read-only
  const single = controller.behavior.collapseSingleOption && singleOption(kit.kinds[field.kind], field.config) !== undefined;
  const readOnly = field.readOnly || single;
  const row = useContext(RowPlace);

  // - empty: what `.inherits()` and `.revealable()` react to (the path's empty value, not just "")
  // - hot path: plain fields (no inherit, no reveal) skip these subscriptions' work entirely
  //   (a no-op subscription: no listener per plain field on every change)
  const special = field.inherited !== undefined || field.def.reveal !== undefined || field.reveals !== undefined;
  const storeSub = special ? controller.store.subscribe : NO_SUBSCRIBE;
  const empty = special ? controller.emptyValue(field.path, field.def) : undefined;
  const isEmpty = useSelector(storeSub, controller.store.getState, (s) => special && isEmptyAt(s.values, field.path, empty));
  const revealed = useSelector(special ? controller.subscribe : NO_SUBSCRIBE, controller.getState, (s) => (special ? s.revealed : NO_PATHS));
  // - `.revealable()` fields that point here and are still collapsed: buttons next to the label
  const collapsedHere = useSelector(
    storeSub,
    controller.store.getState,
    (s) => (field.reveals ? field.reveals.map((r) => isEmptyAt(s.values, r.path, controller.emptyValue(r.path, r.def))) : NO_FLAGS),
    sameFlags,
  );
  const actions = (field.reveals ?? [])
    .filter((r, i) => collapsedHere[i] && !revealed.has(r.path) && !readOnly)
    .map((r) => ({ label: r.label, onClick: () => controller.reveal(r.path) }));

  // - this field collapsed: its button sits at another field (`at`) or stands alone in its frame
  const reveal = field.def.reveal;
  const collapsed = reveal !== undefined && isEmpty && !revealed.has(field.path);
  const [overriding, setOverriding] = useState(false);
  // - `.inherits()`: the last value this field's control wrote; an empty value from elsewhere
  //   (an effect, a reset) ends overriding, the user clearing the input does not
  const written = useRef<unknown>(undefined);
  useLayoutEffect(() => {
    if (!isEmpty || !overriding || field.inherited === undefined) return;
    if (!Object.is(controller.store.get(field.path), written.current)) setOverriding(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEmpty]);
  const bulk = useBulk(field, id, readOnly);
  if (collapsed && (reveal.at !== undefined || readOnly)) return null;

  const context = { path: field.path, id, readOnly, scope: field.scope, ...(field.index !== undefined && { index: field.index }), ...(field.parentScope !== undefined && { parentScope: field.parentScope }) };
  const input = (
    <Input
      field={field}
      id={id}
      readOnly={readOnly}
      invalid={error !== undefined}
      errors={errors.below}
      onBlur={() => controller.blur(field.path)}
      {...(bulk?.state === "mixed" && { mixed: true })}
      {...(field.inherited !== undefined && { onWrite: (value: unknown) => (written.current = value) })}
    />
  );

  let body: ReactNode;
  if (field.kind === "display" || field.kind === "note") body = field.content as ReactNode;
  else if (collapsed) body = null;
  else if (field.inherited === undefined) body = input;
  else {
    // - `.inherits()`: empty shows what applies; overriding shows the input with a way back
    const inherited = isEmpty && !overriding;
    const { Inherited } = kit.layout;
    body = (
      <Inherited
        id={id}
        mode={inherited ? "inherited" : "overridden"}
        inherited={field.inherited as ReactNode}
        readOnly={readOnly}
        onOverride={() => setOverriding(true)}
        onReset={() => {
          controller.change(field.path, empty);
          setOverriding(false);
        }}
        overrideLabel={kit.messages.override}
        resetLabel={kit.messages.useInherited}
      >
        {inherited ? undefined : input}
      </Inherited>
    );
  }

  const ownAction = collapsed ? [{ label: reveal.label, onClick: () => controller.reveal(field.path) }] : [];
  const allActions = [...ownAction, ...actions];
  return (
    <FieldFrame
      id={id}
      kind={field.kind}
      wide={field.wide}
      readOnly={readOnly}
      place={row ? "row" : "form"}
      {...(row?.as !== undefined && { as: row.as })}
      {...(field.label !== undefined && !kit.kinds[field.kind]?.labelInside && { label: field.label })}
      {...(field.hint !== undefined && !collapsed && { hint: hintView(field.hint) })}
      {...(error !== undefined && { error })}
      {...(controller.required(field.path) && { required: true })}
      {...(allActions.length > 0 && { actions: allActions })}
      {...(bulk && { bulk })}
    >
      {/* - content gets the field context too: hooks like useRowArgs work inside display/note */}
      <FieldContext.Provider value={context}>{body}</FieldContext.Provider>
    </FieldFrame>
  );
}

/**
 * Bulk editing: the field's state across the records (form-level fields only).
 * - Subscribes only in a bulk session; elsewhere a no-op (hot path).
 */
function useBulk(field: FieldView, id: string, readOnly: boolean): BulkFieldView | undefined {
  const { controller, kit } = useFormContext();
  const active = controller.getState().bulk !== undefined && !field.scope;
  const view = useSelector(
    active ? controller.subscribe : NO_SUBSCRIBE,
    controller.getState,
    (s) => {
      if (!active || !s.bulk) return undefined;
      const state = s.bulk.set.has(field.path) ? "set" : s.bulk.mixed.has(field.path) ? "mixed" : "same";
      return { total: s.bulk.total, state, values: state === "mixed" ? s.bulk.mixed.get(field.path) : undefined } as const;
    },
    equal,
  );
  if (!view) return undefined;
  const Read = kit.kinds[field.kind]?.read as ComponentType<ReadProps<unknown, unknown>> | undefined;
  return {
    total: view.total,
    state: view.state,
    ...(view.values && {
      values: view.values.map((v, i) => ({
        value: v.value,
        count: v.count,
        ...(Read && { display: <Read id={`${id}-bulk-${i}`} value={v.value} config={field.config} /> }),
      })),
    }),
    ...(!readOnly && view.state === "set" && { onReset: () => controller.reset(field.path) }),
    ...(!readOnly && view.state !== "set" && { onClear: () => controller.change(field.path, controller.emptyValue(field.path, field.def)) }),
  };
}

/** Whether the value at `path` is missing or the path's empty value. */
function isEmptyAt(values: unknown, path: string, empty: unknown): boolean {
  const value = getPath(values, path);
  return value === undefined || value === null || equal(value, empty);
}

interface InputProps {
  readonly field: FieldView;
  readonly id: string;
  readonly readOnly: boolean;
  readonly invalid: boolean;
  readonly errors: Readonly<Record<string, string>>;
  readonly onBlur: () => void;
  /** Told about every value the control writes (before the change). */
  readonly onWrite?: (value: unknown) => void;
  /** Bulk: the records differ here. */
  readonly mixed?: boolean;
}

function Input({ field, id, readOnly, invalid, errors, onBlur, onWrite, mixed }: InputProps) {
  const { controller, kit } = useFormContext();
  const raw = useStore((s) => getPath(s.values, field.path));
  const kind = kit.kinds[field.kind];
  const custom = field.kind === "custom" ? (field.config as { component: ComponentType<FieldProps<unknown, unknown>> }).component : undefined;
  if (!kind && !custom) throw new Error(`form-engine: unknown kind "${field.kind}" at "${field.path}"`);
  useKindCheck(field.kind, id);

  // - the path's empty value (schema adapter, else the kind's); missing values render as it: inputs stay controlled
  const empty = controller.emptyValue(field.path, field.def);
  const value = raw === undefined ? empty : raw;
  const common = {
    id,
    value,
    config: custom ? undefined : field.config,
    ...(field.label !== undefined && { label: field.label }),
  };
  if (readOnly && kind?.read) {
    const Read = kind.read as ComponentType<ReadProps<unknown, unknown>>;
    return <Read {...common} />;
  }
  const Component = (custom ?? kind!.render) as ComponentType<FieldProps<unknown, unknown>>;
  return (
    <Component
      {...common}
      empty={empty}
      onChange={(next) => {
        onWrite?.(next);
        controller.change(field.path, next);
      }}
      onBlur={onBlur}
      readOnly={readOnly}
      invalid={invalid}
      {...(mixed && { mixed: true })}
      {...(Object.keys(errors).length > 0 && { errors })}
      {...(field.placeholder !== undefined && { placeholder: field.placeholder })}
    />
  );
}

// ── rows ───────────────────────────────────────────────────────────────────

type AddOption = string | false | { readonly label: string; readonly row?: (args: never) => unknown } | undefined;
type Removable = boolean | ((args: never) => boolean) | undefined;

const columnsOf = (field: FieldView) => ((field.config as { columns?: Entry[] } | undefined)?.columns ?? []) as Entry[];

/** A row with every column at its empty value, overlaid with `patch`. */
function useEmptyRow(field: FieldView) {
  const { controller } = useFormContext();
  return (patch: unknown = {}) => {
    const index = controller.store.rows.keys(field.path).length;
    const empty = Object.fromEntries(
      columnsOf(field)
        // - content columns (`total: r.display(...)`) hold no value
        .filter((c) => !CONTENT_KINDS.includes(c.def.kind))
        .map((c) => [c.key, controller.emptyValue(`${field.path}.${index}.${c.key}`, c.def)]),
    );
    return { ...empty, ...(patch as object) };
  };
}

function RowsHost({ field }: { field: FieldView }) {
  const { controller, kit, idOf } = useFormContext();
  const { Rows } = kit.layout;
  const options = field.rowsOptions ?? {};
  const rows = field.rows ?? [];
  const columns = columnsOf(field);
  const emptyRow = useEmptyRow(field);
  const keys = useStore(() => controller.store.rows.keys(field.path));
  const error = useStore((s) => s.errors[field.path]);
  const rowErrors = useStore((s) => rowErrorsOf(s.errors, field.path, columns), sameStrings);
  const navigation = useControllerState((s) => s.view.navigation);
  // - one object per list presentation, so cell contexts stay stable
  const place = useMemo(() => (options.as === undefined ? {} : { as: options.as }), [options.as]);

  const add = options.add as AddOption;
  const removable = options.removable as Removable;
  const count = rows.length;
  // - `.unique()`: free values for a new row, `null` when a unique column is used up
  const hasUnique = columns.some((c) => c.def.unique);
  const free = useStore(
    (s) => {
      if (!hasUnique) return NO_FREE;
      const list = getPath(s.values, field.path);
      const visible = (def: FieldDef, row: unknown, a: unknown) => passes(def.conditions, row, a as never);
      return freeValues(columns, kit.kinds, Array.isArray(list) ? list : [], listArgsOf(controller, field, s.values), visible);
    },
    equal,
  );
  const canAdd =
    !field.readOnly && add !== false && (add !== undefined || !options.picker) && free !== null && (options.max === undefined || count < options.max);
  const canRemove = !field.readOnly && (options.min === undefined || count > options.min);

  // - a predicate may read the row: re-evaluated when any row value changes, re-renders only when a result flips
  const removableRows = useStore(
    (s) =>
      typeof removable === "function"
        ? rows.map((row) => (removable as (a: unknown) => boolean)({ ...listArgsOf(controller, field, s.values), row: getPath(s.values, row.path), index: row.index }))
        : NO_FLAGS,
    sameFlags,
  );

  // - own component with its own subscription: totals update without re-rendering the list
  const summary = options.summary ? <SummaryHost field={field} summary={options.summary as (a: unknown) => ReactNode} /> : undefined;
  // - sidebar pickers live in the dialog's left column, unless panels need it for navigation
  const picker = options.picker && (options.picker.options.placement !== "sidebar" || navigation) ? <PickerHost field={field} /> : undefined;

  // - `.revealable()` on a list: while empty and not opened, only its button (here or at `at`)
  const reveal = field.def.reveal;
  const revealed = useControllerState((s) => (reveal ? s.revealed.has(field.path) : false));
  const collapsed = reveal !== undefined && count === 0 && !revealed;

  const newRow = () => {
    // - `.unique()` columns start at their first free value; an explicit row wins
    const patch = typeof add === "object" && add.row ? (add.row as (a: unknown) => object)(listArgsOf(controller, field)) : {};
    return emptyRow({ ...free, ...patch });
  };

  const bulk = useBulk(field, idOf(field.path), field.readOnly);

  if (collapsed) {
    if (reveal.at !== undefined || field.readOnly) return null;
    const { FieldFrame } = kit.layout;
    return (
      <FieldFrame
        id={idOf(field.path)}
        kind="rows"
        wide={field.wide}
        readOnly={false}
        place="form"
        actions={[{ label: reveal.label, onClick: () => controller.reveal(field.path) }]}
      >
        {null}
      </FieldFrame>
    );
  }

  return (
    <Rows
      id={idOf(field.path)}
      wide={field.wide}
      readOnly={field.readOnly}
      columns={columns.map((c) => ({ key: c.key, ...(typeof c.def.label === "string" && { label: c.def.label }) }))}
      rows={rows.map((row) => {
        const allowed = canRemove && (typeof removable === "function" ? removableRows[row.index] === true : removable !== false);
        const rowError = rowErrors[row.index];
        return {
          key: keys[row.index] ?? row.path,
          index: row.index,
          cells: row.fields.map((cell) => ({
            key: cell.key,
            // - cells know they sit in a list (and how it is shown): no label in a table cell, …
            node: (
              <RowPlace.Provider key={cell.key} value={place}>
                <FieldHost field={cell} />
              </RowPlace.Provider>
            ),
          })),
          ...(rowError !== undefined && { error: rowError }),
          ...(allowed && { onRemove: () => controller.rows.remove(field.path, row.index) }),
        };
      })}
      addLabel={typeof add === "string" ? add : typeof add === "object" ? add.label : kit.messages.add}
      {...(canAdd && { onAdd: () => controller.rows.append(field.path, newRow()) })}
      {...(options.sortable && !field.readOnly && { onMove: (from: number, to: number) => controller.rows.move(field.path, from, to) })}
      {...(options.as !== undefined && { as: options.as })}
      {...(options.empty !== undefined && { empty: options.empty })}
      {...(field.label !== undefined && { label: field.label })}
      {...(field.hint !== undefined && { hint: hintView(field.hint) })}
      {...(error !== undefined && { error })}
      {...(picker && !field.readOnly && { picker })}
      {...(summary !== undefined && { summary })}
      {...(bulk && { bulk })}
    />
  );
}

function SummaryHost({ field, summary }: { field: FieldView; summary: (args: unknown) => ReactNode }) {
  const { controller } = useFormContext();
  return <>{useStore((s) => summary(listArgsOf(controller, field, s.values)))}</>;
}

const NO_FLAGS: boolean[] = [];
const NO_KEYS: string[] = [];
const NO_PATHS: ReadonlySet<string> = new Set();
const NO_BLOCKED: readonly (boolean | string | undefined)[] = [];
const NO_SUBSCRIBE = () => () => {};
const NO_ERRORS: { own?: string; below: Record<string, string> } = { below: {} };
const NO_FREE: Record<string, unknown> = {};
const sameFlags = (a: boolean[], b: boolean[]) => a.length === b.length && a.every((v, i) => v === b[i]);

// ── picker ─────────────────────────────────────────────────────────────────

type PickerDef = {
  readonly items: (args: unknown) => readonly unknown[];
  readonly key: (item: unknown) => string;
  readonly toRow: (item: unknown, args: unknown) => unknown;
  readonly label: (item: unknown) => unknown;
  readonly caption?: (item: unknown) => unknown;
  readonly search?: (item: unknown) => string;
  readonly unique?: string;
  readonly placement?: "sidebar" | "inline";
  readonly placeholder?: Dyn<string | undefined, never>;
  readonly empty?: Dyn<string | undefined, never>;
  readonly custom?: { readonly label: string; readonly row: (args: unknown) => unknown };
  readonly disabled?: (args: unknown) => boolean | string | undefined;
  readonly itemDisabled?: (item: unknown, args: unknown) => boolean | string | undefined;
};

/**
 * The picker of a list: items → rows.
 * - Re-reads items whenever their keys change (context, filters by values).
 * - Items whose key is already in the list (`unique`) are disabled.
 * - `hidden`: the list is hidden (a sidebar that keeps its place): disabled, no items.
 */
export function PickerHost({ field, hidden = false }: { field: FieldView; hidden?: boolean }) {
  const { controller, kit } = useFormContext();
  const o = field.rowsOptions?.picker?.options as PickerDef | undefined;
  const emptyRow = useEmptyRow(field);
  const argsWith = (values: unknown) => listArgsOf(controller, field, values);

  const keys = useStore((s) => (o && !hidden ? o.items(argsWith(s.values)).map(o.key) : NO_KEYS), sameStrings);
  const used = useStore((s) => {
    if (!o?.unique) return [];
    const list = getPath(s.values, field.path);
    return (Array.isArray(list) ? list : []).map((row) => String(getPath(row, o.unique!)));
  }, sameStrings);
  // - a string says why; a hidden or read-only list cannot be picked into, but keeps the form's reason
  const block = useStore((s) => {
    const own = o?.disabled?.(argsWith(s.values));
    return hidden || field.readOnly ? (typeof own === "string" ? own : true) : (own ?? false);
  });
  const texts = useStore(
    (s) => {
      const args = argsWith(s.values) as never;
      return [o?.placeholder === undefined ? undefined : resolve(o.placeholder, args), o?.empty === undefined ? undefined : resolve(o.empty, args)] as const;
    },
    equal,
  );
  // - per item: re-evaluated on every change (stock, values), re-renders only when a result changes
  const blocked = useStore(
    (s) => {
      if (!o?.itemDisabled || hidden) return NO_BLOCKED;
      const args = argsWith(s.values);
      return o.items(args).map((item) => o.itemDisabled!(item, args));
    },
    equal,
  );

  const entries = useMemo(() => {
    if (!o) return [];
    if (hidden) return [];
    const taken = new Set(used);
    return o.items(listArgsOf(controller, field)).map((item, i) => {
      const key = o.key(item);
      const label = o.label(item);
      // - taken (unique) or blocked by the form (`itemDisabled`; a string says why)
      const block = blocked[i];
      const reason = typeof block === "string" ? block : undefined;
      const caption = o.caption?.(item);
      return { item, key, label: label as ReactNode, ...(caption !== undefined && { caption: caption as ReactNode }), text: o.search?.(item) ?? (typeof label === "string" ? label : key), disabled: taken.has(key) || Boolean(block), ...(reason && { reason }) };
    });
    // - `keys` stands for the items: recompute when they change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [o, keys, used, blocked, hidden]);

  if (!o) return null;
  const { Picker } = kit.layout;
  const disabled = Boolean(block);
  const [placeholder, empty] = texts;
  const append = (row: unknown) => controller.rows.append(field.path, emptyRow(row));
  return (
    <Picker
      items={entries.map(({ item: _item, ...entry }) => entry)}
      placement={o.placement ?? "inline"}
      disabled={disabled}
      onPick={(key) => {
        const entry = entries.find((e) => e.key === key);
        if (!disabled && entry && !entry.disabled) append(o.toRow(entry.item, listArgsOf(controller, field)));
      }}
      {...(typeof block === "string" && { reason: block })}
      {...(placeholder !== undefined && { placeholder })}
      {...(empty !== undefined && { empty })}
      {...(o.custom && !disabled && { custom: { label: o.custom.label, onAdd: () => append(o.custom!.row(listArgsOf(controller, field))) } })}
    />
  );
}

/** Errors at `items.<i>` or below it that no column shows, per row index. */
function rowErrorsOf(errors: Record<string, string>, path: string, columns: readonly Entry[]): string[] {
  const result: string[] = [];
  const prefix = `${path}.`;
  for (const [p, message] of Object.entries(errors)) {
    if (!p.startsWith(prefix)) continue;
    const [index, column] = p.slice(prefix.length).split(".");
    if (column !== undefined && columns.some((c) => c.key === column || c.key.startsWith(`${column}.`))) continue;
    const i = Number(index);
    if (Number.isInteger(i)) result[i] ??= message;
  }
  return result;
}

const sameStrings = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

// ── sections and panels ────────────────────────────────────────────────────

export function Sections({ sections }: { sections: readonly SectionView[] }) {
  const { kit } = useFormContext();
  const { Section } = kit.layout;
  return (
    <>
      {sections.map((section) => (
        <Section
          key={section.index}
          {...(section.name !== undefined && { name: section.name })}
          {...(section.description !== undefined && { description: section.description })}
          {...(section.before !== undefined && { before: section.before as ReactNode })}
          {...(section.after !== undefined && { after: section.after as ReactNode })}
          // - no visible field: no children, so the kit renders no empty grid
          {...(section.fields.length > 0 && { children: section.fields.map((field) => <FieldHost key={field.path} field={field} />) })}
        />
      ))}
    </>
  );
}

export function PanelNavHost() {
  const { controller, kit } = useFormContext();
  const panels = useControllerState((s) => s.view.panels);
  const lists = useControllerState((s) => s.view.lists);
  const active = useControllerState((s) => s.view.activePanel);
  const invalid = useControllerState((s) => s.errorPanels);
  const { PanelNav } = kit.layout;
  const listOf = (path: string) => lists?.find((l) => l.path === path);

  // - a `ListPanel`'s rows: the navigation adds, moves and removes them like a list's rows
  const removeOf = (p: (typeof panels)[number]) => {
    const list = p.list && listOf(p.list.path);
    if (!p.list || !list || list.readOnly) return undefined;
    const { removable, min } = list.options as { removable?: boolean | ((a: unknown) => boolean); min?: number };
    if (min !== undefined && list.count <= min) return undefined;
    const row = getPath(controller.store.getState().values, `${p.list.path}.${p.list.index}`);
    if (removable === false || (typeof removable === "function" && !removable({ ...listArgsOfList(controller), row, index: p.list.index }))) return undefined;
    const { path, index } = p.list;
    return () => {
      controller.rows.remove(path, index);
      if (active === list.base + index) controller.setPanel(index > 0 ? list.base + index - 1 : -1);
    };
  };

  return (
    <PanelNav
      panels={panels.map((p) => {
        const onRemove = removeOf(p);
        return {
          index: p.index,
          name: p.name,
          active: p.active,
          invalid: invalid.has(p.index),
          ...statusView(p.status, invalid.has(p.index), kit.messages.panelInvalid),
          ...(p.list && { list: p.list.path }),
          ...(onRemove && { onRemove }),
        };
      })}
      onSelect={controller.setPanel}
      {...(lists && {
        lists: lists.map((l) => {
          const add = l.options.add as AddOption;
          const max = (l.options as { max?: number }).max;
          const canAdd = !l.readOnly && add !== false && (add !== undefined || !l.options.picker) && (max === undefined || l.count < max);
          const newRow = () => {
            const empty = Object.fromEntries(
              l.columns.filter((c) => !CONTENT_KINDS.includes(c.def.kind)).map((c) => [c.key, controller.emptyValue(`${l.path}.${l.count}.${c.key}`, c.def)]),
            );
            const patch = typeof add === "object" && add.row ? (add.row as (a: unknown) => object)(listArgsOfList(controller)) : {};
            return { ...empty, ...patch };
          };
          return {
            key: l.path,
            ...(l.label !== undefined && { label: l.label }),
            addLabel: typeof add === "string" ? add : typeof add === "object" ? add.label : kit.messages.add,
            ...(canAdd && {
              onAdd: () => {
                controller.rows.append(l.path, newRow());
                controller.setPanel(l.base + l.count);
              },
            }),
            ...(l.options.sortable &&
              !l.readOnly && {
                onMove: (from: number, to: number) => {
                  controller.rows.move(l.path, from, to);
                  if (active === l.base + from) controller.setPanel(l.base + to);
                },
              }),
          };
        }),
      })}
    />
  );
}

/** Arguments of a `ListPanel`'s list callbacks (`add.row`, `removable`): form level. */
function listArgsOfList(controller: Controller) {
  return { ...controller.args(), values: controller.store.getState().values, parent: undefined };
}


/**
 * Arguments of list-level callbacks (`add`, `picker`, `summary`, `removable`).
 * - `parent`: the row the list sits in (nested lists), `undefined` at form level.
 */
function listArgsOf(controller: Controller, field: FieldView, values: unknown = controller.store.getState().values) {
  return { ...controller.args(), values, parent: field.scope ? getPath(values, field.scope) : undefined };
}

/** Set for the cells of a list: where they sit and how the list is shown. */
const RowPlace = createContext<{ readonly as?: "table" | "cards" | "inline" } | null>(null);

/** A hint as the kit gets it: always an object. */
function hintView(hint: Hint): HintView {
  return typeof hint === "string" ? { text: hint } : hint;
}

/**
 * A panel state as the kit gets it: state and tone always set.
 * - An error in the panel beats whatever the panel reports.
 */
function statusView(status: PanelStatus | undefined, invalid: boolean, invalidHint: string): { status?: PanelStatusView } {
  if (invalid) return { status: { state: "incomplete", tone: "danger", hint: invalidHint } };
  if (status === undefined) return {};
  const s = typeof status === "string" ? { state: status } : status;
  const tone: Tone = s.tone ?? (s.state === "complete" ? "success" : s.state === "incomplete" ? "warning" : "neutral");
  return { status: { state: s.state, tone, ...(s.hint !== undefined && { hint: s.hint }) } };
}

/** Errors of a field: the one at its path, and those below it keyed relative to it. */
function errorsAt(errors: Record<string, string>, path: string): { own?: string; below: Record<string, string> } {
  // - hot path: most of the time there are no errors at all
  if (Object.keys(errors).length === 0) return NO_ERRORS;
  const below: Record<string, string> = {};
  const prefix = `${path}.`;
  for (const [p, message] of Object.entries(errors)) if (p.startsWith(prefix)) below[p.slice(prefix.length)] = message;
  const own = errors[path];
  return own === undefined ? { below } : { own, below };
}
