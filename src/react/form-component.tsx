import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  createController,
  defaultErrorAdapter,
  equal,
  isLoadFailure,
  isUnavailable,
  type AnyDefinition,
  type BulkInput,
  type Args,
  type Controller,
  type Element,
  type FormStore,
  type LoadFailure,
  type Unavailable,
  type PathValue,
  type RowArgs,
  type RowsPath,
  type Size,
  type SpecData,
} from "../core";
import { FormContext, useOptionalFieldContext, type FormContextValue } from "./context";
import { useArgs, useSelector, useValues, type FieldArgs } from "./hooks";
import { PanelNavHost, PickerHost, Sections } from "./renderer";
import type { Kit } from "./types";

// ── types ──────────────────────────────────────────────────────────────────

type TypesOf<Def> = NonNullable<Def extends { readonly "~types"?: infer X } ? X : never>;
type ValueOf<Def> = TypesOf<Def> extends { value: infer V } ? V : never;
type InputOf<Def> = TypesOf<Def> extends { input: infer I } ? I : never;
type PropsOf<Def> = TypesOf<Def> extends { props: infer P } ? P : never;
type ValuesOf<Def> = TypesOf<Def> extends { values: infer T } ? T : never;
type CtxOf<Def> = TypesOf<Def> extends { ctx: infer C } ? C : never;
/** What the call site passes as `value`: the record, or what a loader turns into it. */
export type GivenOf<Def> = TypesOf<Def> extends { given: infer G } ? ([G] extends [never] ? ValueOf<Def> : G) : ValueOf<Def>;

/** Props every generated form takes. */
export interface BaseFormProps<V, I, R> {
  /** The record to edit; without it the form creates. */
  readonly value?: V;
  /** Saves the input; throw to reject (the kit's error adapter turns errors into messages). */
  readonly action: (input: I) => Promise<R> | R;
  /** After a successful save, with the action's result (navigate, show a secret, …). */
  readonly onSuccess?: (result: R) => void;
  /** Dialog opener; the dialog manages its open state itself. */
  readonly trigger?: ReactNode;
  /** Controlled dialog. */
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  /** Render on the page instead of in a dialog. */
  readonly inline?: boolean;
  /** Presentation overrides for this call site. */
  readonly title?: string;
  readonly description?: string;
  readonly submitLabel?: string;
  /** The button while saving and right after (one form, several uses: "Buy label", "Apply and next"). */
  readonly pendingLabel?: string;
  readonly doneLabel?: string;
  /** Data for the form is still loading: placeholders, no submit; the session starts when it is done. */
  readonly pending?: boolean;
  /** Show the record only: every field read-only, no submit. Switching it starts a fresh session. */
  readonly readOnly?: boolean;
}

export type FormProps<Def, R> = BaseFormProps<GivenOf<Def>, InputOf<Def>, R> & PropsOf<Def>;

type OutputOf<Def> = TypesOf<Def> extends { output: infer O } ? O : never;

/**
 * Props of `<Form.Bulk>`: several records at once.
 * - `action` gets the records, the changes (validated values at the set paths only) and those paths.
 */
export type BulkFormProps<Def, R> = Omit<BaseFormProps<never, never, R>, "value" | "action"> & {
  readonly records: readonly ValueOf<Def>[];
  readonly action: (input: BulkInput<ValueOf<Def>, OutputOf<Def>>) => Promise<R> | R;
} & PropsOf<Def>;

/** What `form(...)` returns in React: a component, plus its definition for tests and tooling. */
export interface FormComponent<Def> {
  <R = unknown>(props: FormProps<Def, R>): ReactElement;
  /**
   * The same form for several records at once (bulk editing).
   * - Shared values are shown, differing ones start empty ("mixed"); only what the user sets is sent.
   * - Runs no loader (`.load`): pass the records themselves.
   */
  readonly Bulk: <R = unknown>(props: BulkFormProps<Def, R>) => ReactElement;
  readonly definition: Def;
  /** `useValues`, typed by this form. */
  readonly useValues: <R>(select: (values: ValuesOf<Def>) => R) => R;
  /** `useArgs` at form level, typed by this form. */
  readonly useArgs: <R>(select: (args: Args<ValuesOf<Def>, CtxOf<Def>, PropsOf<Def>, ValueOf<Def>>) => R) => R;
  /**
   * `useArgs` inside a row of the list at `path`, typed by it.
   * - Throws when used outside such a row.
   */
  readonly useRowArgs: <Q extends RowsPath<ValuesOf<Def>>, R>(
    path: Q,
    select: (args: RowArgs<ValuesOf<Def>, CtxOf<Def>, PropsOf<Def>, Element<PathValue<ValuesOf<Def>, Q>>, undefined, ValueOf<Def>>) => R,
  ) => R;
}

const BASE_KEYS = ["value", "action", "onSuccess", "trigger", "open", "onOpenChange", "inline", "title", "description", "submitLabel", "pendingLabel", "doneLabel", "pending", "readOnly", "records"];

// ── helpers ────────────────────────────────────────────────────────────────

/** Keep the previous object while its top-level entries are the same (hook results, rest props). */
function useShallowStable<T>(value: T): T {
  const ref = useRef(value);
  const prev = ref.current;
  const same =
    Object.is(prev, value) ||
    (typeof prev === "object" &&
      typeof value === "object" &&
      prev !== null &&
      value !== null &&
      Object.keys(prev).length === Object.keys(value).length &&
      Object.entries(value).every(([k, v]) => Object.is((prev as Record<string, unknown>)[k], v)));
  if (!same) ref.current = value;
  return ref.current;
}

/** Whether the spec has a list with a sidebar picker (as far as it is known without values). */
function hasSidebar(spec: SpecData): boolean {
  if (spec.navigation) return false;
  return spec.panels.some((p) =>
    p.sections.some((s) =>
      s.fields.some((f) => f.def.kind === "rows" && (f.def.config as { options?: { picker?: { options?: { placement?: string } } } } | undefined)?.options?.picker?.options?.placement === "sidebar"),
    ),
  );
}

/**
 * What the data hooks (loader, context hook) reported last.
 * - `undefined`: nothing yet (not mounted, or still loading).
 * - `record`: only with a loader; `undefined` = create.
 */
type HostReport =
  | { readonly state: "ready"; readonly ctx: unknown; readonly record: unknown }
  | { readonly state: "failed"; readonly failure: LoadFailure }
  | { readonly state: "unavailable"; readonly unavailable: Unavailable }
  | undefined;

/**
 * A title before the session opened (while data loads or failed to load).
 * - Static texts as they are; a function is tried with `values` and `ctx` missing: one that reads
 *   only `props`, `value` or `edit` shows, one that reads values throws and shows after opening.
 */
function preview(text: unknown, args: object): string | undefined {
  if (typeof text !== "function") return typeof text === "string" ? text : undefined;
  try {
    const result: unknown = text({ values: undefined, ctx: undefined, ...args });
    return typeof result === "string" ? result : undefined;
  } catch {
    return undefined;
  }
}

/** Size from the content unless the spec sets one: a left column (panels, sidebar picker) is `xl`. */
function sizeOf(spec: SpecData, sidebar: boolean): Size {
  if (spec.size) return spec.size;
  if (spec.navigation || sidebar) return "xl";
  const hasRows = spec.panels.some((p) => p.sections.some((s) => s.fields.some((f) => f.def.kind === "rows")));
  return hasRows ? "lg" : "md";
}

const SAVED_MS = 2000;

// ── component ──────────────────────────────────────────────────────────────

export function createFormComponent<Def extends AnyDefinition>(definition: Def, kit: Kit): FormComponent<Def> {
  const { spec } = definition;
  const autosave = spec.autosave !== undefined && spec.autosave !== false;
  const sidebarInSpec = hasSidebar(spec);

  function Form(all: Record<string, unknown>) {
    const base = all as unknown as BaseFormProps<unknown, unknown, unknown>;
    const readOnly = base.readOnly === true;
    // - `<Form.Bulk records>`: several records; a new list starts a fresh session (inline)
    const records = all.records as readonly unknown[] | undefined;
    const bulk = records ? { records } : {};
    const props = useShallowStable(Object.fromEntries(Object.entries(all).filter(([k]) => !BASE_KEYS.includes(k))));
    // - context from the definition's hook, reported by <ContextHost> (mounted only while open)
    const [host, setHost] = useState<HostReport>(undefined);
    // - data hooks (loader, context) run in <DataHost>, mounted only while open
    const hosted = definition.context !== undefined || definition.load !== undefined;
    const ready = host?.state === "ready" ? host : undefined;
    const ctx = ready?.ctx;
    // - with a loader the record comes from it, else from the call site
    const record = definition.load ? ready?.record : base.value;
    const failure = host?.state === "failed" ? host.failure : undefined;
    const unavailableContent = host?.state === "unavailable" ? host.unavailable.content : undefined;
    const stopped = failure !== undefined || unavailableContent !== undefined;
    // - no data to open with: the `pending` prop, or data hooks without a result (loading, failed, unavailable)
    const loading = base.pending === true || (hosted && ready === undefined);

    const handlers = useRef(base);
    handlers.current = base;
    const close = useRef<() => void>(() => {});
    // - a session runs from open (with data) until the dialog closes
    const opened = useRef(false);

    const [controller] = useState<Controller>(() => {
      const c = createController({
        definition,
        kinds: kit.kinds,
        ...(kit.behavior && { behavior: kit.behavior }),
        ...(kit.schema && { schema: kit.schema }),
        ...(kit.errors && { errors: kit.errors }),
        action: (input: unknown) => handlers.current.action(input),
        onSuccess: (result: unknown) => {
          handlers.current.onSuccess?.(result);
          close.current();
        },
      });
      // - inline forms with their data are open from the first render (no empty frame)
      if (base.inline && !loading) {
        c.open({ value: record, ...bulk, ctx, props, readOnly });
        opened.current = true;
      }
      return c;
    });

    const uid = useId();
    const context = useMemo<FormContextValue>(
      () => ({ controller, kit, idOf: (path) => `${uid}-${path}` }),
      [controller, uid],
    );
    const state = useSelector(controller.subscribe, controller.getState, (s) => s);

    // ── open / close ───────────────────────────────────────────────────────
    const [internalOpen, setInternalOpen] = useState(false);
    const controlled = base.open !== undefined;
    const open = base.inline ? true : controlled ? base.open! : internalOpen;
    const setOpen = (next: boolean) => {
      if (!controlled) setInternalOpen(next);
      handlers.current.onOpenChange?.(next);
    };
    const [discarding, setDiscarding] = useState(false);

    close.current = () => {
      const after = spec.afterSubmit ?? "close";
      if (!base.inline && !autosave && after === "close") setOpen(false);
    };

    const requestClose = () => {
      // - a confirm is on top: close requests come from it (focus, outside clicks), not from the user
      if (discarding || controller.getState().confirm) return;
      const dirty = controller.isDirty();
      if (controller.behavior.confirmDiscard && dirty && !controller.getState().pending) setDiscarding(true);
      else setOpen(false);
    };

    // - a dialog starts a fresh session on every open, as soon as its data is there
    useLayoutEffect(() => {
      if (!open) {
        opened.current = false;
        return;
      }
      if (opened.current || loading) return;
      controller.open({ value: record, ...bulk, ctx, props, readOnly });
      opened.current = true;
    });

    // - inline: a new record from outside reloads the form, unless the user is editing
    // - a loaded record that refreshes (refetch after a save) counts the same
    const lastValue = useRef<unknown>(records ?? record);
    useLayoutEffect(() => {
      const current = records ?? record;
      if (!base.inline || !opened.current || loading || Object.is(lastValue.current, current)) return;
      lastValue.current = current;
      // - after a save the form is not dirty: the refetched record comes in without losing the user's place
      if (!controller.isDirty()) controller.refresh({ value: record, ...bulk, ctx, props, readOnly });
    });

    // - switching between view and edit starts a fresh session
    const lastReadOnly = useRef(readOnly);
    useLayoutEffect(() => {
      if (!opened.current || lastReadOnly.current === readOnly) return;
      lastReadOnly.current = readOnly;
      controller.open({ value: record, ...bulk, ctx, props, readOnly });
    });

    useLayoutEffect(() => {
      if (opened.current && !loading) controller.setContext({ ctx, props });
    }, [controller, ctx, props, loading]);

    // ── browser duties ─────────────────────────────────────────────────────
    // - leaving the page with unsaved changes asks first (autosave forms flush instead);
    //   a successful save makes the saved values the baseline, so it no longer asks after it
    useEffect(() => {
      if (!open || readOnly || autosave || !controller.behavior.confirmDiscard) return;
      const onBeforeUnload = (event: BeforeUnloadEvent) => {
        if (!controller.isDirty()) return;
        event.preventDefault();
        event.returnValue = "";
      };
      window.addEventListener("beforeunload", onBeforeUnload);
      return () => window.removeEventListener("beforeunload", onBeforeUnload);
    }, [controller, open, readOnly]);

    useEffect(() => {
      if (!state.focus) return;
      const el = document.getElementById(context.idOf(state.focus.path));
      el?.focus({ preventScroll: true });
      el?.scrollIntoView?.({ block: "center", behavior: "smooth" });
    }, [state.focus, context]);

    useEffect(() => {
      if (!autosave) return;
      const flush = () => controller.flush();
      const onVisibility = () => document.visibilityState === "hidden" && flush();
      window.addEventListener("pagehide", flush);
      document.addEventListener("visibilitychange", onVisibility);
      return () => {
        window.removeEventListener("pagehide", flush);
        document.removeEventListener("visibilitychange", onVisibility);
        // - unmount (dialog closed, route left): nothing younger than the debounce is lost
        flush();
      };
    }, [controller]);

    const [saved, setSaved] = useState(false);
    useEffect(() => {
      if (state.saves === 0) return;
      setSaved(true);
      const timer = setTimeout(() => setSaved(false), SAVED_MS);
      return () => clearTimeout(timer);
    }, [state.saves]);

    // ── render ─────────────────────────────────────────────────────────────
    const { layout, messages } = kit;
    const formId = `${uid}-form`;
    const activePanel = state.view.panels.find((p) => p.active);
    const submit = state.view.submit;
    const submitLabel = base.submitLabel ?? submit?.label ?? messages.submit;
    // - before the session: the previous session's view is stale, so try the spec's texts directly
    const early = { props, edit: (definition.load ? base.value : record) !== undefined || records !== undefined, value: record, ...(records && { bulk: records }) };
    const title = base.title ?? (opened.current ? state.view.title : preview(spec.title, early));
    const description = base.description ?? (opened.current ? state.view.description : preview(spec.description, early));

    const onSubmit = (event: FormEvent) => {
      event.preventDefault();
      void controller.submit();
    };
    // - Ctrl/Cmd+Enter submits from anywhere in the form, also from textareas
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !autosave && !readOnly) {
        event.preventDefault();
        void controller.submit();
      }
    };

    // - placeholders until the first session with data; a later refetch keeps the form
    // - a failed load shows instead of the fields (the session survives: a retry brings them back)
    // - `unavailable(content)`: the hook's content instead of the fields, nothing to submit
    const showLoading = loading && !opened.current && !stopped;
    const failureMessage = failure ? ((kit.errors ?? defaultErrorAdapter)(failure.error)?.message ?? messages.loadFailed) : undefined;
    const body = unavailableContent !== undefined ? (
      <>{unavailableContent as ReactNode}</>
    ) : failure ? (
      layout.LoadError ? (
        <layout.LoadError message={failureMessage!} retryLabel={messages.retry} {...(failure.retry && { retry: failure.retry })} />
      ) : (
        <layout.Summary messages={[failureMessage!]} />
      )
    ) : showLoading ? (
      <layout.Loading />
    ) : (
      <form id={formId} noValidate onSubmit={onSubmit} onKeyDown={onKeyDown}>
        {activePanel && <Sections sections={activePanel.sections} />}
      </form>
    );
    // - the core keeps the sidebar while its list is hidden: the dialog does not change size
    const sidebar = !showLoading && !stopped && !readOnly ? state.view.sidebar : undefined;
    const aside = sidebar ? <PickerHost field={sidebar.field} hidden={sidebar.hidden} /> : undefined;
    const blocked = submit?.disabled;
    const footer = (
      <>
        {state.summary.length > 0 && <layout.Summary messages={state.summary} />}
        {readOnly ? null : autosave ? (
          <layout.AutosaveStatus pending={state.pending} saved={saved} />
        ) : (
          <layout.SubmitButton
            form={formId}
            label={submitLabel}
            pending={state.pending}
            saved={saved}
            disabled={loading || state.busy || blocked !== undefined}
            destructive={spec.submit?.destructive ?? false}
            {...((base.pendingLabel ?? submit?.pending) !== undefined && { pendingLabel: base.pendingLabel ?? submit!.pending })}
            {...((base.doneLabel ?? submit?.done) !== undefined && { savedLabel: base.doneLabel ?? submit!.done })}
            {...(typeof blocked === "string" && { reason: blocked })}
            {...(spec.submit?.icon !== undefined && { icon: spec.submit.icon })}
          />
        )}
      </>
    );
    const nav = spec.navigation && !showLoading ? <PanelNavHost /> : undefined;
    // - inside the shell's content, not beside it: dialog libraries (e.g. Radix) recognise nested
    //   dialogs by the React tree; as siblings, focus moving into the confirm reads as
    //   "interaction outside" and the form dialog asks to close again
    const confirms = (
      <>
        <layout.ConfirmDialog
          open={state.confirm !== undefined}
          title={state.confirm?.title ?? messages.confirmTitle}
          message={state.confirm?.message ?? ""}
          confirm={state.confirm?.action ?? messages.confirmAction}
          cancel={messages.cancel}
          destructive={false}
          onConfirm={() => void controller.confirm()}
          onCancel={controller.dismiss}
        />
        <layout.ConfirmDialog
          open={discarding}
          title={messages.discardTitle}
          message={messages.discardMessage}
          confirm={messages.discardConfirm}
          cancel={messages.keepEditing}
          destructive
          onConfirm={() => {
            setDiscarding(false);
            setOpen(false);
          }}
          onCancel={() => setDiscarding(false)}
        />
      </>
    );
    const shared = {
      ...(title !== undefined && { title }),
      ...(description !== undefined && { description }),
      ...(nav && { nav }),
      ...(aside && { aside }),
      footer,
      children: (
        <>
          {body}
          {confirms}
        </>
      ),
    };

    return (
      <FormContext.Provider value={context}>
        {/* - the context hook runs only while the form is open: a closed dialog loads nothing */}
        {hosted && open && (
          <DataHost
            load={definition.load}
            context={definition.context}
            props={props}
            value={base.value}
            store={controller.store}
            ready={opened.current}
            onReport={setHost}
          />
        )}
        {base.inline ? (
          <layout.Inline {...shared} />
        ) : (
          <layout.Dialog
            {...shared}
            open={open}
            onOpenChange={(next) => (next ? setOpen(true) : requestClose())}
            size={sizeOf(spec, aside !== undefined || (!readOnly && sidebarInSpec))}
            {...(base.trigger !== undefined && { trigger: base.trigger })}
          />
        )}
      </FormContext.Provider>
    );
  }

  // - the generic hooks, typed by this form (they still read the form from context)
  const useFormValues = (select: (values: unknown) => unknown) => useValues(select);
  const useFormArgs = (select: (args: FieldArgs) => unknown) => useArgs(select);
  const useFormRowArgs = (path: string, select: (args: FieldArgs) => unknown) => {
    const field = useOptionalFieldContext();
    if (!field?.scope.startsWith(`${path}.`)) throw new Error(`form-engine: useRowArgs("${path}") used outside a row of "${path}"`);
    return useArgs(select);
  };
  const Bulk = (props: Record<string, unknown>) => <Form {...props} />;
  return Object.assign(Form as unknown as FormComponent<Def>, {
    Bulk,
    definition,
    useValues: useFormValues,
    useArgs: useFormArgs,
    useRowArgs: useFormRowArgs,
  }) as FormComponent<Def>;
}

/**
 * Runs the definition's data hooks and reports their state: loader first, then the context hook.
 * - A component of its own so the hooks only run while it is mounted: while the dialog is open
 *   (or always, inline). A closed dialog with a trigger loads nothing.
 * - Memo: re-runs when its inputs, a selection or the hooks' own state change, not on every keystroke.
 * - On unmount it reports "nothing": a reopened dialog waits for fresh data instead of using the old.
 * - `select` subscribes to the store; before the session opened (`ready`) it yields `undefined`
 *   (the store still holds the previous session's values).
 */
const DataHost = memo(function DataHost({
  load,
  context,
  props,
  value,
  store,
  ready,
  onReport,
}: {
  load: ((args: { props: unknown; value: unknown }) => unknown) | undefined;
  context: ((args: { props: unknown; value: unknown; select: <R>(fn: (values: unknown) => R) => R | undefined }) => unknown) | undefined;
  props: unknown;
  value: unknown;
  store: FormStore<unknown>;
  ready: boolean;
  onReport: (update: (prev: HostReport) => HostReport) => void;
}) {
  // - each call is a hook: same calls in the same order on every run (the rules of hooks);
  //   whether `load` / `context` exist is fixed per definition
  const select = <R,>(fn: (values: unknown) => R): R | undefined =>
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useSelector(store.subscribe, store.getState, (s) => (ready ? fn(s.values) : undefined), equal);
  // - structural: hooks that build new objects on every call (`.filter()`, `.map()`) must not loop
  const loaded = useStructuralStable(load ? load({ props, value }) : null);
  const record = loaded === null || loaded === undefined || isLoadFailure(loaded) || isUnavailable(loaded) ? undefined : loaded;
  const ctx = useStructuralStable(context ? context({ props, value: load ? record : value, select }) : null);

  useLayoutEffect(() => {
    onReport((prev) => {
      const next = reportOf(loaded, ctx, record);
      return same(prev, next) ? prev : next;
    });
  }, [loaded, ctx, record, onReport]);
  useLayoutEffect(() => () => onReport(() => undefined), [onReport]);
  return null;
});

/** One state from both hooks: a failure or "unavailable" of either wins, then loading, then ready. */
function reportOf(loaded: unknown, ctx: unknown, record: unknown): HostReport {
  for (const result of [loaded, ctx]) {
    if (isLoadFailure(result)) return { state: "failed", failure: result };
    if (isUnavailable(result)) return { state: "unavailable", unavailable: result };
  }
  if (loaded === undefined || ctx === undefined) return undefined;
  // - `null` from the context slot means "no context hook"
  return { state: "ready", ctx: ctx === null ? undefined : ctx, record };
}

function same(a: HostReport, b: HostReport): boolean {
  if (a === b) return true;
  if (!a || !b || a.state !== b.state) return false;
  if (a.state === "ready" && b.state === "ready") return Object.is(a.ctx, b.ctx) && Object.is(a.record, b.record);
  if (a.state === "failed" && b.state === "failed") return a.failure === b.failure;
  return a.state === "unavailable" && b.state === "unavailable" && a.unavailable === b.unavailable;
}

/**
 * Keep the previous value while it is structurally the same.
 * - Plain objects, arrays, maps and sets compared a few levels deep; everything else by identity.
 * - Bounded and skips framework elements (`$$typeof`): those can be cyclic.
 */
function useStructuralStable<T>(value: T): T {
  const ref = useRef(value);
  if (!alike(ref.current, value, 6)) ref.current = value;
  return ref.current;
}

function alike(a: unknown, b: unknown, depth: number): boolean {
  if (Object.is(a, b)) return true;
  if (depth === 0 || typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if ("$$typeof" in a || "$$typeof" in b || Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((v, i) => alike(v, (b as unknown[])[i], depth - 1));
  if (a instanceof Map) return a.size === (b as Map<unknown, unknown>).size && [...a].every(([k, v]) => alike(v, (b as Map<unknown, unknown>).get(k), depth - 1));
  if (a instanceof Set) return a.size === (b as Set<unknown>).size && [...a].every((v) => (b as Set<unknown>).has(v));
  if (Object.getPrototypeOf(a) !== Object.prototype && Object.getPrototypeOf(a) !== null) return false;
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => alike((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], depth - 1));
}
