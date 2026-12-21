import { createAutosave, type Autosave } from "./autosave";
import { defaultBehavior, type Behavior } from "./behavior";
import { defaultErrorAdapter, routeErrors, type ConfirmRequest, type ErrorAdapter, type ServerError } from "./errors";
import type { FormDefinition } from "./form";
import type { Kinds } from "./kind";
import { resolve } from "./args";
import { equal } from "./equal";
import { getPath } from "./path";
import { bulkUnits, inUnits, mergeRecords, patched, unitsAt, type BulkState, type BulkValue } from "./bulk";
import { validate, type FieldErrors } from "./schema";
import { emptyValueOf, schemaInfo, Session, type SchemaAdapter } from "./session";
import type { FieldDef } from "./field";
import { initialValues } from "./spec";
import { createStore, type FormStore } from "./store";
import { createSubmitter, type SubmitOutcome, type Submitter } from "./submit";
import { evaluate, type Slot, type View } from "./view";

/** What the controller exposes besides the store. A new object on every change. */
export interface ControllerState {
  readonly view: View;
  /** Authored index of the panel the user looks at. */
  readonly activePanel: number;
  /** The form was opened with a record. */
  readonly edit: boolean;
  /** A save is running. */
  readonly pending: boolean;
  /** Messages without a visible field: unplaced errors, then the server's message. */
  readonly summary: readonly string[];
  /** Authored indexes of panels with errors. */
  readonly errorPanels: ReadonlySet<number>;
  /** The server asks to confirm; answer with `confirm()` or `dismiss()`. */
  readonly confirm?: ConfirmRequest;
  /** Incremented after every successful save (for "saved" indicators). */
  readonly saves: number;
  /** Paths of `.revealable()` fields the user opened in this session. */
  readonly revealed: ReadonlySet<string>;
  /** Work registered with `busy()` is in flight: submit is blocked. */
  readonly busy: boolean;
  /** The session is a read-only view (`open({ readOnly })`). */
  readonly readOnly: boolean;
  /** Several records are edited at once (`open({ records })`). */
  readonly bulk?: BulkState;
  /** Request to focus a field; `seq` changes with every request. */
  readonly focus?: { readonly path: string; readonly seq: number };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyDefinition = FormDefinition<any, any, any, any, any, any, any>;

/** Action input of a definition. */
export type InputOf<D> = NonNullable<D extends { readonly "~types"?: infer X } ? X : never> extends { input: infer I } ? I : never;

export interface ControllerOptions<D extends AnyDefinition, R> {
  readonly definition: D;
  readonly kinds: Kinds;
  readonly behavior?: Partial<Behavior>;
  readonly schema?: SchemaAdapter;
  readonly errors?: ErrorAdapter;
  readonly action: (input: InputOf<D>) => Promise<R> | R;
  readonly onSuccess?: (result: R) => void;
}

export interface OpenInput {
  /** The record being edited; `undefined` creates. */
  readonly value?: unknown;
  readonly ctx?: unknown;
  readonly props?: unknown;
  /** Show the record only: every field read-only, nothing to submit. */
  readonly readOnly?: boolean;
  /**
   * Edit these records at once (bulk): `value` is ignored, the action gets a `BulkInput`.
   * - Values the records share are shown; where they differ the field starts empty ("mixed").
   * - Only what the user sets is validated (per record) and sent.
   */
  readonly records?: readonly unknown[];
}

export interface Controller<R = unknown> {
  readonly store: FormStore<unknown>;
  readonly behavior: Behavior;
  getState(): ControllerState;
  subscribe(listener: () => void): () => void;
  /** Start a session: initial values, fresh history, no errors. Call before anything else. */
  open(input?: OpenInput): void;
  /**
   * A newer version of the open record (a refetch): take it over without losing the user's place.
   * - Values it opens with equal the shown ones: nothing to reload (only `value`, `ctx`, `props` change).
   * - Else it starts over like `open`, keeping the active panel and the revealed fields.
   * - Call it only while not dirty: it replaces the values.
   */
  refresh(input?: OpenInput): void;
  /** New context or props (e.g. from hooks on every render); re-evaluates when they changed. */
  setContext(input: { readonly ctx?: unknown; readonly props?: unknown }): void;
  /** A user edit: runs effects, validation timing and autosave. Code that sets values uses `store.set`. */
  change(path: string, value: unknown): void;
  /** The user left a field. */
  blur(path: string): void;
  /** User list operations (same effects as `change`). */
  readonly rows: {
    append(path: string, row: unknown): void;
    insert(path: string, index: number, row: unknown): void;
    remove(path: string, index: number): void;
    move(path: string, from: number, to: number): void;
  };
  setPanel(index: number): void;
  /** Empty value of a field at a path (schema adapter → kind → list `[]`). */
  emptyValue(path: string, def: FieldDef): unknown;
  /** Required marker for a path (schema adapter; `false` without one). */
  required(path: string): boolean;
  /** Current arguments of dynamic properties (`values`, `ctx`, `props`, `edit`, `value`). */
  args(): { readonly values: unknown; readonly ctx: unknown; readonly props: unknown; readonly edit: boolean; readonly value: unknown };
  submit(): Promise<SubmitOutcome<R>>;
  confirm(): Promise<SubmitOutcome<R>>;
  dismiss(): void;
  /** Show a `.revealable()` field that is still collapsed, and focus it. */
  reveal(path: string): void;
  /**
   * Back to the last saved values, else to those the session opened with (same record, context and props).
   * - With `path`: only there (errors there go too); in bulk the unit is no longer set.
   */
  reset(path?: string): void;
  /**
   * The user changed something since the form opened or was last saved (in bulk: set any unit).
   * - A successful save makes the saved values the baseline: changes made while saving stay dirty.
   */
  isDirty(): boolean;
  /**
   * Mark work in flight (an upload, a lookup): submit is blocked and autosave waits until it settles.
   * - Returns the same promise, so it can wrap the call: `await api.busy(upload(file))`.
   */
  busy<T>(work: Promise<T>): Promise<T>;
  /** Save a waiting autosave now (page hidden, form closed). */
  flush(): void;
  dispose(): void;
}

type Args = { values: unknown; ctx: unknown; props: unknown; edit: boolean; value: unknown; bulk?: readonly unknown[]; row?: unknown; index?: number };

/** What a submit sent: the form's values then, and in bulk the set units. */
type Sent = { readonly values: unknown; readonly paths?: readonly string[] };

const inScope = (path: string, scope: string) => path === scope || path.startsWith(`${scope}.`);
const pick = (errors: FieldErrors, scope: string) => Object.fromEntries(Object.entries(errors).filter(([p]) => inScope(p, scope)));

/**
 * One form, framework-free: store + evaluation + rules + saving.
 * - Bindings render `getState().view` and the store, and forward user events.
 * - Every store change re-evaluates the view and applies the session's updates
 *   (fixed values, emptied hidden fields) until nothing changes.
 */
export function createController<D extends AnyDefinition, R = unknown>(options: ControllerOptions<D, R>): Controller<R> {
  type I = InputOf<D>;
  const spec = options.definition.spec;
  const autosaving = spec.autosave !== undefined && spec.autosave !== false;
  const behavior: Behavior = {
    ...defaultBehavior,
    ...options.behavior,
    // - with autosave every valid change is a submit: validate as the user types
    ...(autosaving && { validation: "change" as const }),
  };

  const store = createStore<unknown>({});
  // - the kit's adapter, bound to this form's schema
  const info = schemaInfo(options.schema, options.definition.schema);
  const session = new Session(behavior, options.kinds, info);
  const listeners = new Set<() => void>();
  let ctx: unknown;
  let props: unknown = {};
  let edit = false;
  let readOnly = false;
  let busyCount = 0;
  let lastOpen: OpenInput = {};
  let activePanel = 0;
  let serverMessage: string | undefined;
  let focusSeq = 0;
  // - per session: keeps derived configs stable by identity (see `evaluate`)
  let memo = new Map<string, unknown>();
  // - bulk session: each record's own values, the compared units, what the user set
  let perRecord: readonly unknown[] | undefined;
  let units: readonly string[] = [];
  let mixed: ReadonlyMap<string, readonly BulkValue[]> = new Map();
  let bulkSet = new Set<string>();
  // - what the last submit sent (form values, and in bulk the set units); a confirmed retry sends it again
  let sent: Sent = { values: undefined };
  // - a save succeeded this session: the store's initial values are the saved ones
  let savedBaseline = false;

  /** Server request + the form's own wording (`confirm.title` / `confirm.action` in the spec). */
  const confirmOf = (request: ConfirmRequest): ConfirmRequest => {
    const a = args(store.getState().values);
    const title = spec.confirm?.title !== undefined ? resolve(spec.confirm.title as never, a as never) : request.title;
    const action = spec.confirm?.action !== undefined ? resolve(spec.confirm.action as never, a as never) : request.action;
    return { ...request, ...(title !== undefined && { title }), ...(action !== undefined && { action }) };
  };
  let state: ControllerState;

  const args = (values: unknown): Args => ({ values, ctx, props, edit, value: lastOpen.value, ...(lastOpen.records && { bulk: lastOpen.records }) });

  // ── evaluation ───────────────────────────────────────────────────────────

  const compute = (values: unknown = store.getState().values): View =>
    evaluate({
      spec,
      values,
      ctx,
      props,
      edit,
      value: lastOpen.value,
      ...(lastOpen.records && { bulk: lastOpen.records }),
      readOnly,
      activePanel,
      memo,
      kinds: options.kinds,
    });

  /** Bulk: a mixed unit the user has not set yet (the engine never fills it). */
  const isMixed = (path: string) => mixed.has(path) && !bulkSet.has(path);
  const bulkState = (): BulkState | undefined => (perRecord ? { total: perRecord.length, mixed, set: new Set(bulkSet) } : undefined);

  /** Evaluate and apply session updates until stable (bounded: updates converge quickly). */
  const settle = (): View => {
    let view = compute();
    for (let round = 0; round < 5; round++) {
      const values = store.getState().values;
      const updates = session.updates(view, values, store.keyedPath, perRecord ? isMixed : undefined);
      if (updates.length === 0) break;
      store.batch(() => {
        for (const u of updates) store.set(u.path, u.value);
      });
      const picks = updates.filter((u) => u.picked);
      if (picks.length > 0) adoptPicks(picks, view);
      view = compute();
    }
    return view;
  };

  /**
   * The only option, chosen by the engine, counts as a default, not as a user change.
   * - Its reactions run (`onChange`, `effects`): what follows from the choice is filled in too.
   * - Neither the choice nor what the reactions write synchronously makes the form dirty
   *   (no autosave, no "discard?"); writes after an `await` count as changes.
   * - Not in a read-only view: nothing is edited there.
   */
  const adoptPicks = (picks: readonly { path: string; value: unknown }[], view: View) => {
    const written = new Set(picks.map((p) => p.path));
    if (!readOnly) {
      // - nested in a user change (bulk): keep that change's recording
      const outer = recording;
      recording = written;
      try {
        for (const p of picks) {
          runEffect(p.path, p.value, view);
          runSpecEffects(p.path);
        }
      } finally {
        recording = outer;
      }
    }
    store.adopt([...written]);
  };

  const publish = (patch: Partial<ControllerState> = {}, view = settle()) => {
    const routed = routeErrors(store.getState().errors, view);
    state = {
      ...state,
      ...patch,
      view,
      activePanel: view.activePanel,
      edit,
      readOnly,
      summary: [...routed.unplaced, ...(serverMessage ? [serverMessage] : [])],
      errorPanels: routed.panels,
    };
    if (!perRecord && state.bulk) {
      const { bulk: _bulk, ...rest } = state;
      state = rest;
    }
    for (const l of [...listeners]) l();
  };

  // - store changes from anywhere (user, effects, custom components) re-evaluate the view
  let publishing = false;
  const unsubscribe = store.subscribe(() => {
    if (publishing) return;
    publishing = true;
    try {
      publish();
    } finally {
      publishing = false;
    }
  });

  // ── validation timing ────────────────────────────────────────────────────

  const prepared = () => session.prepare(state.view, store.getState().values);

  /**
   * Re-validate after a user action at `path`.
   * - `"change"`, or after a submit on blur: show every error at and below `path`.
   * - After a submit on change: only drop errors that are fixed, never add new ones while typing.
   */
  const revalidate = async (path: string, reason: "change" | "blur") => {
    const { submitted, errors: before } = store.getState();
    const live = behavior.validation === "change";
    if (!live && !submitted) return;
    if (!live && reason === "change" && Object.keys(pick(before, path)).length === 0) return;

    const values = store.getState().values;
    const result = await validate(options.definition.schema, prepared());
    // - stale: the user typed on while validating
    if (store.getState().values !== values) return;
    const found = pick(result.errors ?? {}, path);
    const next = live || reason === "blur" ? found : Object.fromEntries(Object.entries(found).filter(([p]) => p in before));
    store.setErrors(next, path);
  };

  // ── saving ───────────────────────────────────────────────────────────────

  const submitter: Submitter<R> = createSubmitter<unknown, I, R>({
    schema: options.definition.schema,
    action: options.action,
    ...(options.errors && { errors: options.errors }),
    ...(spec.toInput && {
      toInput: (data: unknown) => (spec.toInput as unknown as (d: unknown, a: Args) => I | null | undefined)(data, args(store.getState().values)),
    }),
    ...(spec.confirm && {
      retry: (data: unknown) => (spec.confirm!.retry as unknown as (d: unknown, a: Args) => unknown)(data, args(store.getState().values)),
    }),
    onPending: (pending) => publish({ pending }, state.view),
  });

  const requestFocus = (errors: FieldErrors, view: View) => {
    const first = routeErrors(errors, view).placed[0];
    if (!first) return undefined;
    // - focus the field that shows the error: `to.1` has no element of its own, `to` has
    const slot = view.slots.find((s) => s.path === first.owner);
    if (slot && slot.panel !== activePanel) activePanel = slot.panel;
    return behavior.focusFirstError ? { path: first.owner, seq: ++focusSeq } : undefined;
  };

  const applyServerError = (error: ServerError) => {
    serverMessage = error.message;
    store.setErrors({ ...store.getState().errors, ...error.fields });
  };

  /**
   * After a successful save the saved values are the baseline: not dirty, no "discard?", no leave-page prompt.
   * - Only what was sent: values changed while saving stay dirty.
   * - Bulk: the records now hold the sent units; those agree across them and are no longer set
   *   (unless the user changed them again meanwhile).
   */
  const rebase = ({ values, paths }: Sent) => {
    savedBaseline = true;
    if (!perRecord || !paths) {
      store.rebase(values);
      return;
    }
    const current = store.getState().values;
    perRecord = perRecord.map((record) => patched(record, values, paths));
    mixed = new Map([...mixed].filter(([unit]) => !paths.includes(unit)));
    bulkSet = new Set([...bulkSet].filter((unit) => !paths.includes(unit) || !equal(getPath(current, unit), getPath(values, unit))));
    store.rebase(patched(store.getState().initial, values, paths));
  };

  /** Handle an outcome; `interactive` = a submit by the user (focus, panel switch). */
  const settleOutcome = (outcome: SubmitOutcome<R>, { values, ...rest }: Sent, interactive: boolean): SubmitOutcome<R> => {
    switch (outcome.status) {
      case "invalid": {
        store.setErrors(outcome.errors);
        autosave?.failed();
        const focus = interactive ? requestFocus(outcome.errors, state.view) : undefined;
        publish(focus ? { focus } : {});
        break;
      }
      case "failed": {
        applyServerError(outcome.error);
        autosave?.failed();
        const focus = interactive && outcome.error.fields ? requestFocus(outcome.error.fields, state.view) : undefined;
        publish(focus ? { focus } : {});
        break;
      }
      case "confirm":
        publish({ confirm: confirmOf(outcome.confirm) });
        break;
      case "success": {
        serverMessage = undefined;
        autosave?.saved(values);
        if (spec.afterSubmit === "reset") reopen();
        else {
          // - before `onSuccess`: it may leave the page, the leave-page prompt must see a clean form
          rebase({ values, ...rest });
          if (interactive) store.setErrors({});
        }
        publish({ saves: state.saves + 1, ...(perRecord && { bulk: bulkState()! }) });
        options.onSuccess?.(outcome.result);
        break;
      }
      default:
        break;
    }
    return outcome;
  };

  // - bulk: validation happens per record beforehand, the action gets a `BulkInput`
  const bulkSubmitter: Submitter<R> = createSubmitter<unknown, unknown, R>({
    schema: { "~standard": { version: 1, vendor: "form-engine", validate: (value) => ({ value }) } },
    action: options.action as (input: unknown) => Promise<R> | R,
    ...(options.errors && { errors: options.errors }),
    onPending: (pending) => publish({ pending }, state.view),
  });

  const save = async (interactive: boolean): Promise<SubmitOutcome<R>> => {
    const values = store.getState().values;
    serverMessage = undefined;
    if (interactive) store.markSubmitted();
    const { confirm: _dropped, ...rest } = state;
    state = rest;
    if (perRecord) return saveBulk(values, interactive);
    // - this submit's own record: a later submit (autosave) may replace `sent` before this one settles
    const own: Sent = { values };
    sent = own;
    return settleOutcome(await submitter.submit(prepared()), own, interactive);
  };

  /**
   * Bulk save: every record with the set units applied must pass the schema there.
   * - Errors elsewhere (a record invalid before) do not block: they are not sent.
   * - `changes`: the validated values at the set paths (from the first record that passes as a whole,
   *   else the form's values).
   */
  const saveBulk = async (values: unknown, interactive: boolean): Promise<SubmitOutcome<R>> => {
    const paths = [...bulkSet];
    if (paths.length === 0) return { status: "cancelled" };
    const records = perRecord!;
    const checks = await Promise.all(records.map((own) => validate(options.definition.schema, session.prepare(state.view, patched(own, values, paths)))));
    const errors: FieldErrors = {};
    for (const check of checks) for (const [p, m] of Object.entries(check.errors ?? {})) if (inUnits(paths, p)) errors[p] ??= m;
    if (Object.keys(errors).length > 0) return settleOutcome({ status: "invalid", errors }, { values }, interactive);
    const output = checks.find((c) => !c.errors)?.value ?? values;
    const input = { records: lastOpen.records!, changes: patched({}, output, paths), paths };
    const own: Sent = { values, paths };
    sent = own;
    return settleOutcome(await bulkSubmitter.submit(input), own, interactive);
  };

  /** Bulk: units touched by a user action become set. */
  const markSet = (paths: Iterable<string>) => {
    let changed = false;
    for (const path of paths) {
      for (const unit of unitsAt(units, path)) {
        if (bulkSet.has(unit)) continue;
        bulkSet.add(unit);
        changed = true;
      }
    }
    if (changed) publish({ bulk: bulkState()! });
  };

  /**
   * One user action: in bulk, every path it writes (also through effects) is recorded and set.
   * - Writes after an `await` in an effect are not recorded.
   */
  const userAction = (path: string, run: () => void) => {
    if (!perRecord) {
      run();
      afterUserChange(path);
      return;
    }
    const outer = recording;
    const marks = new Set([path]);
    recording = marks;
    try {
      run();
      afterUserChange(path);
    } finally {
      recording = outer;
    }
    markSet(marks);
  };

  const autosave: Autosave<unknown> | undefined = autosaving
    ? createAutosave({
        delay: typeof spec.autosave === "number" ? spec.autosave : behavior.autosaveDelay,
        save: () => void save(false),
      })
    : undefined;

  // ── user events ──────────────────────────────────────────────────────────

  // - paths written by effects while a single-option choice is applied (see `adoptPicks`)
  let recording: Set<string> | undefined;
  const write = (path: string, value: unknown) => {
    recording?.add(path);
    store.set(path, value);
  };

  const runEffect = (path: string, value: unknown, view: View = state.view) => {
    const slot: Slot | undefined = view.slots.find((s) => s.path === path);
    const effect = slot?.def.onChange as ((v: unknown, tools: unknown) => void | Promise<void>) | undefined;
    if (!slot || !effect) return;
    const values = store.getState().values;
    const at = (relative: string) => (slot.scope ? `${slot.scope}.${relative}` : relative);
    const tools = {
      set: (relative: string, next: unknown) => write(at(relative), next),
      rows: rowTools(at),
      args: {
        ...args(values),
        ...(slot.scope && { row: getPath(values, slot.scope), index: slot.index, parent: slot.parentScope === undefined ? undefined : getPath(values, slot.parentScope) }),
      },
    };
    guarded(() => effect(value, tools));
  };

  /** Row operations for effects: identity-keeping, not user changes. */
  const rowTools = (at: (path: string) => string) => {
    const list = (path: string) => {
      const absolute = at(path);
      recording?.add(absolute);
      return absolute;
    };
    return {
      append: (path: string, row: unknown) => store.rows.append(list(path), row),
      insert: (path: string, index: number, row: unknown) => store.rows.insert(list(path), index, row),
      remove: (path: string, index: number) => store.rows.remove(list(path), index),
      move: (path: string, from: number, to: number) => store.rows.move(list(path), from, to),
    };
  };

  /** Run an effect: sync ones apply in the same tick, failures show like a save error. */
  const guarded = (run: () => void | Promise<void>) => {
    const fail = (error: unknown) => {
      serverMessage = (options.errors ?? defaultErrorAdapter)(error)?.message;
      publish();
    };
    try {
      const result = run();
      if (result instanceof Promise) result.catch(fail);
    } catch (error) {
      fail(error);
    }
  };

  /** Form-level `effects` whose `on` covers `path` (equal, below or above it). */
  const runSpecEffects = (path: string) => {
    for (const effect of spec.effects ?? []) {
      const on = effect.on as readonly string[];
      if (!on.some((p) => p === path || path.startsWith(`${p}.`) || p.startsWith(`${path}.`))) continue;
      const tools = { ...args(store.getState().values), set: write, rows: rowTools((p) => p) };
      guarded(() => (effect.run as (t: unknown) => void | Promise<void>)(tools));
    }
  };

  const afterUserChange = (path: string) => {
    runSpecEffects(path);
    void revalidate(path, "change");
    autosave?.change(store.getState().values);
  };

  let reopen = () => {};

  const controller: Controller<R> = {
    store,
    behavior,
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    reveal(path) {
      if (state.revealed.has(path)) return;
      // - the user asked for the field: the cursor goes there
      publish({ revealed: new Set([...state.revealed, path]), focus: { path, seq: ++focusSeq } }, state.view);
    },
    reset(path) {
      if (path === undefined) {
        if (!savedBaseline) return controller.open(lastOpen);
        // - after a save: back to what was saved, not to the record the session opened with
        bulkSet = new Set();
        serverMessage = undefined;
        store.reset(store.getState().initial);
        if (perRecord) publish({ bulk: bulkState()! });
        return;
      }
      store.batch(() => {
        store.set(path, getPath(store.getState().initial, path));
        store.setErrors({}, path);
      });
      if (perRecord) {
        const covered = new Set(unitsAt(units, path));
        bulkSet = new Set([...bulkSet].filter((u) => !covered.has(u)));
        publish({ bulk: bulkState()! });
      }
    },
    isDirty: () => (perRecord ? bulkSet.size > 0 : store.isDirty()),
    busy(work) {
      busyCount++;
      publish({ busy: true }, state.view);
      const done = () => {
        busyCount--;
        if (busyCount > 0) return;
        publish({ busy: false }, state.view);
        // - a change made while busy was not autosaved: try now
        if (autosave && store.isDirty()) autosave.change(store.getState().values);
      };
      return work.then(
        (result) => (done(), result),
        (error: unknown) => {
          done();
          throw error;
        },
      );
    },
    open(input = {}) {
      ctx = input.ctx;
      props = input.props ?? {};
      edit = input.value !== undefined || input.records !== undefined;
      readOnly = input.readOnly === true;
      lastOpen = input;
      activePanel = 0;
      serverMessage = undefined;
      savedBaseline = false;
      sent = { values: undefined };
      reopen = () => {
        session.reset();
        memo = new Map();
        bulkSet = new Set();
        if (!input.records) {
          perRecord = undefined;
          units = [];
          mixed = new Map();
          store.reset(initialValues(spec, { value: input.value, ctx, props }));
          return;
        }
        // - bulk: each record's own values, compared unit by unit before the session starts
        if (input.records.length === 0) throw new Error("form-engine: a bulk session needs at least one record");
        perRecord = input.records.map((record) => initialValues(spec, { value: record, ctx, props }));
        units = bulkUnits(compute(perRecord[0]));
        const slotOf = new Map(compute(perRecord[0]).slots.map((s) => [s.path, s]));
        const merged = mergeRecords(perRecord, units, (path) => {
          const slot = slotOf.get(path);
          return slot ? emptyValueOf(path, slot.def, options.kinds, info) : undefined;
        });
        mixed = merged.mixed;
        state = { ...state, bulk: bulkState()! };
        store.reset(merged.values);
      };
      submitter.dismiss();
      bulkSubmitter.dismiss();
      autosave?.cancel();
      const { focus: _focus, confirm: _confirm, ...rest } = state;
      state = { ...rest, saves: 0, revealed: new Set() };
      reopen();
      // - fixed values are applied by the store subscription; the settled state is the baseline
      autosave?.saved(store.getState().values);
      if (store.isDirty()) store.reset(store.getState().values);
    },
    refresh(input = {}) {
      // - the usual case after a save: the refetched record is what the form shows; reopening would
      //   only reset the panel, new row keys would remount rows (and drop the focus in them)
      if (!input.records && !perRecord && (input.readOnly === true) === readOnly) {
        const next = initialValues(spec, { value: input.value, ctx: input.ctx, props: input.props ?? {} });
        if (equal(next, store.getState().values)) {
          ctx = input.ctx;
          props = input.props ?? {};
          edit = input.value !== undefined;
          lastOpen = input;
          savedBaseline = false;
          publish();
          return;
        }
      }
      const { revealed, saves } = state;
      const panel = activePanel;
      controller.open(input);
      activePanel = panel;
      publish({ revealed, saves });
    },
    setContext(input) {
      if (Object.is(input.ctx, ctx) && Object.is(input.props, props)) return;
      ctx = input.ctx;
      props = input.props ?? {};
      publish();
    },
    change(path, value) {
      if (readOnly) return;
      userAction(path, () => {
        store.set(path, value);
        runEffect(path, value);
      });
    },
    blur(path) {
      store.touch(path);
      void revalidate(path, "blur");
    },
    rows: {
      append: (path, row) => userAction(path, () => store.rows.append(path, row)),
      insert: (path, index, row) => userAction(path, () => store.rows.insert(path, index, row)),
      remove: (path, index) => userAction(path, () => store.rows.remove(path, index)),
      move: (path, from, to) => userAction(path, () => store.rows.move(path, from, to)),
    },
    args: () => args(store.getState().values),
    emptyValue: (path, def) => emptyValueOf(path, def, options.kinds, info),
    required: (path) => info?.required?.(path) ?? false,
    setPanel(index) {
      if (index === activePanel) return;
      activePanel = index;
      publish();
    },
    submit: () => {
      // - nothing to save in a read-only view, while work is in flight, or while the spec blocks it
      if (readOnly || busyCount > 0 || state.view.submit?.disabled !== undefined) return Promise.resolve({ status: "cancelled" as const });
      autosave?.cancel();
      return save(true);
    },
    async confirm() {
      // - the retry sends what the submit sent: that is the baseline after success
      const retried = sent;
      const { confirm: _dropped, ...rest } = state;
      state = rest;
      publish();
      return settleOutcome(await (perRecord ? bulkSubmitter : submitter).confirm(), retried, true);
    },
    dismiss() {
      submitter.dismiss();
      bulkSubmitter.dismiss();
      const { confirm: _dropped, ...rest } = state;
      state = rest;
      publish();
    },
    flush: () => autosave?.flush(),
    dispose() {
      autosave?.flush();
      unsubscribe();
      listeners.clear();
    },
  };

  state = {
    // - nothing is evaluated before `open`: user functions never see missing props
    view: { navigation: spec.navigation, panels: [], activePanel: -1, slots: [] },
    activePanel: 0,
    edit: false,
    pending: false,
    summary: [],
    errorPanels: new Set(),
    saves: 0,
    revealed: new Set(),
    busy: false,
    readOnly: false,
  };
  return controller;
}
