import type { Args, Content } from "./args";
import { createFactory, type Factory } from "./factory";
import type { Kinds } from "./kind";
import type { StandardSchemaV1 } from "./schema";
import { normalize, type DeepPartial, type DefaultsFn, type SpecData, type SpecLayout, type ToInputFn } from "./spec";

type In<S extends StandardSchemaV1> = StandardSchemaV1.InferInput<S>;
type Out<S extends StandardSchemaV1> = StandardSchemaV1.InferOutput<S>;

/** What a context hook returns when its data could not be loaded (see `loadFailed`). */
export interface LoadFailure {
  readonly "~failure": true;
  readonly error: unknown;
  /** Offered as "try again" (e.g. the query's refetch). */
  readonly retry?: () => void;
}

/** Report a load error from a context hook: the form shows it instead of its fields. */
export function loadFailed(error: unknown, retry?: () => void): LoadFailure {
  return { "~failure": true, error, ...(retry && { retry }) };
}

export function isLoadFailure(value: unknown): value is LoadFailure {
  return typeof value === "object" && value !== null && (value as { "~failure"?: unknown })["~failure"] === true;
}

/** What a context hook returns when the form cannot be used here (no account connected, …). */
export interface Unavailable {
  readonly "~unavailable": true;
  readonly content: Content;
}

/** Show `content` instead of the form (a way to connect an account, an explanation); nothing to submit. */
export function unavailable(content: Content): Unavailable {
  return { "~unavailable": true, content };
}

export function isUnavailable(value: unknown): value is Unavailable {
  return typeof value === "object" && value !== null && (value as { "~unavailable"?: unknown })["~unavailable"] === true;
}

/**
 * Record loader: runs while the form is open, may call hooks; gets what the call site passed as `value`.
 * - Returns the record to edit; `null`: nothing to load, the form creates; `undefined`: still loading.
 * - `loadFailed(…)` / `unavailable(…)` as in the context hook.
 */
export type LoadHook<P, G, V> = (args: { readonly props: P; readonly value: G | undefined }) => V | null | undefined | LoadFailure | Unavailable;

/** Arguments of a context hook. */
export interface ContextArgs<P, V, T> {
  readonly props: P;
  /** The record the form was opened with (`undefined` when creating). */
  readonly value: V | undefined;
  /**
   * A selection of the current values (queries that depend on them); the hook runs again when it
   * changes (structurally).
   * - `undefined` until the session has opened: the context comes first, `defaults` may read it.
   * - A hook itself: call it unconditionally, in the same order on every run.
   */
  readonly select: <R>(fn: (values: T) => R) => R | undefined;
}

/**
 * Context hook: runs inside the engine while the form is open, may call hooks.
 * - Return `undefined` while data is loading: the form shows placeholders and opens once it is there.
 *   Data that depends on values loads after opening: return the context without it meanwhile.
 * - Return `loadFailed(error, retry)` when loading failed: the form shows the error.
 * - Return `unavailable(content)` when the form cannot be used: `content` shows instead.
 * - With `.load(…)`: `value` is the loaded record (`undefined` while it loads).
 */
export type ContextHook<P, C, V = unknown, T = unknown> = (args: ContextArgs<P, V, T>) => C | LoadFailure | Unavailable | undefined;

/**
 * A defined form, ready for a binding (`/react`) to render.
 * - Type parameters carry what the call site needs: record, action input, props.
 * - `G`: what the call site passes as `value` when a loader turns it into the record (`never`: the record itself)
 */
export interface FormDefinition<T, O, V, I, C, P, G = never> {
  readonly schema: StandardSchemaV1<T, O>;
  readonly spec: SpecData;
  readonly context?: ContextHook<P, C, V, T>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly load?: LoadHook<P, any, V>;
  /** - phantom carrier for bindings, never set at runtime */
  readonly "~types"?: { values: T; output: O; value: V; input: I; ctx: C; props: P; given: G };
}

/**
 * What `form()` returns, as a type-level function of the definition.
 * - Core: the definition itself. Bindings plug in their own result (`/react`: a component).
 * - `this`-based higher-kinded type: `Wrapped<W, Def>` reads `out` with `def` set to `Def`.
 */
export interface Wrap {
  readonly def: unknown;
  readonly out: unknown;
}
export interface DefinitionWrap extends Wrap {
  readonly out: this["def"];
}
export type Wrapped<W extends Wrap, Def> = (W & { readonly def: Def })["out"];

// - the two captured slots; `any` marks "not written" (see ValueOf / InputOf)
/* eslint-disable @typescript-eslint/no-explicit-any */
type IsUnknown<X> = unknown extends X ? (IsAny<X> extends true ? false : true) : false;
// - an undeclared record (`unknown`) leaves `defaults`' parameter open (`any`): annotate it, or use `.value<V>()`
type AnyDefaults<T, C, P, V = unknown> = DefaultsFn<IsUnknown<V> extends true ? any : V, NoInfer<T>, C, P>;
type AnyToInput<T, O, C, P, V = unknown> = ToInputFn<NoInfer<O>, any, NoInfer<T>, C, P, V>;
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Spec as authored: layout plus the two captured slots. */
// - naked type parameters: their constraint types unannotated parameters, they capture the function
type Authored<T, O, C, P, D, X, V = unknown> = SpecLayout<T, C, P, NoInfer<O>, V> & { readonly defaults?: D; readonly toInput?: X };

type IsAny<X> = 0 extends 1 & X ? true : false;

/** Record type: the annotated first parameter of `defaults`, else partial values. */
type ValueOf<D, T> = D extends (value: infer V, ...rest: never[]) => unknown
  ? IsAny<V> extends true
    ? DeepPartial<T>
    : unknown extends V
      ? DeepPartial<T>
      : Exclude<V, undefined>
  : DeepPartial<T>;

/** Record type: declared with `.value<V>()`, else from `defaults`. */
type RecordOf<V, D, T> = IsUnknown<V> extends true ? ValueOf<D, T> : V;

/** Action input: what `toInput` returns, else the validated output. */
type InputOf<X, O> = X extends (...args: never[]) => infer I ? (IsAny<I> extends true ? O : Exclude<I, null | undefined>) : O;

/**
 * Typing pattern for every `define`:
 * - `defaults` and `toInput` are captured as type parameters: they yield record and input type
 *   and keep literal return types (inferring them through the spec would widen literals)
 * - everything else is checked against the spec directly (contextual types, unknown keys)
 */
type Define<K extends Kinds, T, O, C, P, W extends Wrap, V = unknown, G = never> = <
  // - constraint without `| undefined`: a union here would drop the contextual types
  D extends AnyDefaults<T, C, P, V> = AnyDefaults<T, C, P, V>,
  X extends AnyToInput<T, O, C, P, V> = AnyToInput<T, O, C, P, V>,
>(
  define: (f: Factory<K, T, C, P, Args<T, C, P, V>>) => Authored<T, O, C, P, D, X, V>,
) => Wrapped<W, FormDefinition<T, O, RecordOf<V, D, T>, InputOf<X, O>, C, P, G>>;

/**
 * Chain for forms that need typed props, a typed record or a context hook.
 * - Needed so `f` knows their types before the spec is written.
 */
export interface FormChain<K extends Kinds, T, O, C, P, W extends Wrap = DefinitionWrap, V = unknown> {
  /** Declare the form's own call-site props. */
  props<NewP extends object>(): FormChain<K, T, O, C, NewP, W, V>;
  /**
   * Declare the record type the form edits (`value` at the call site, in `args` and in the context hook).
   * - With `.load(…)` after it: what the call site passes, which the loader turns into the record.
   */
  value<NewV>(): FormChain<K, T, O, C, P, W, NewV>;
  /**
   * Load the record when the form opens (a dialog for a table row that only has the id).
   * - Gets the call site's `value`; returns the record, `null` to create, `undefined` while loading.
   * - The record is `value` everywhere after it (args, `defaults`, the context hook) and makes the form `edit`.
   */
  load<NewV>(hook: LoadHook<P, V, NewV>): LoadedChain<K, T, O, C, P, W, NewV, V>;
  /** Provide context from hooks (master data, permissions, …). */
  context<NewC>(hook: ContextHook<P, NewC, V, T>): Omit<FormChain<K, T, O, NewC, P, W, V>, "load">;
  /** Write the spec. */
  define: Define<K, T, O, C, P, W, V>;
}

/** The chain after `.load(…)`: the record type is set, the call site passes `G`. */
export interface LoadedChain<K extends Kinds, T, O, C, P, W extends Wrap, V, G> {
  context<NewC>(hook: ContextHook<P, NewC, V, T>): Pick<LoadedChain<K, T, O, NewC, P, W, V, G>, "define">;
  define: Define<K, T, O, C, P, W, V, G>;
}

export interface FormFn<K extends Kinds, W extends Wrap = DefinitionWrap> {
  /** Short form: no props, no context. */
  <
    S extends StandardSchemaV1,
    D extends AnyDefaults<In<S>, undefined, {}> = AnyDefaults<In<S>, undefined, {}>,
    X extends AnyToInput<In<S>, Out<S>, undefined, {}> = AnyToInput<In<S>, Out<S>, undefined, {}>,
  >(
    schema: S,
    define: (f: Factory<K, In<NoInfer<S>>, undefined, {}>) => Authored<In<NoInfer<S>>, Out<NoInfer<S>>, undefined, {}, D, X>,
  ): Wrapped<W, FormDefinition<In<S>, Out<S>, ValueOf<D, In<S>>, InputOf<X, Out<S>>, undefined, {}>>;
  /** Chain: `.props<P>()`, `.context(hook)`, then `.define(f => …)`. */
  <S extends StandardSchemaV1>(schema: S): FormChain<K, In<S>, Out<S>, undefined, {}, W>;
}

/**
 * Create the `form` function for a set of kinds.
 * - Bindings pass `wrap` to turn each definition into their result (`W` types it).
 * - Apps usually get `form` from their kit.
 */
export function createForm<K extends Kinds, W extends Wrap = DefinitionWrap>(
  kinds: K,
  wrap: (definition: FormDefinition<unknown, unknown, unknown, unknown, unknown, unknown>) => unknown = (d) => d,
): FormFn<K, W> {
  const factory = createFactory(kinds);

  type Hooks = { readonly context?: ContextHook<never, unknown>; readonly load?: LoadHook<never, unknown, unknown> };

  const build = (schema: StandardSchemaV1, define: (f: never) => unknown, hooks: Hooks = {}) =>
    wrap({
      schema,
      spec: normalize(define(factory as never) as never),
      ...(hooks.context && { context: hooks.context as ContextHook<unknown, unknown> }),
      ...(hooks.load && { load: hooks.load as LoadHook<unknown, unknown, unknown> }),
    });

  const chain = (schema: StandardSchemaV1, hooks: Hooks = {}): FormChain<K, never, never, never, never> => ({
    props: () => chain(schema, hooks) as never,
    value: () => chain(schema, hooks) as never,
    load: (load) => chain(schema, { ...hooks, load: load as LoadHook<never, unknown, unknown> }) as never,
    context: (hook) => chain(schema, { ...hooks, context: hook as ContextHook<never, unknown> }) as never,
    define: ((define: (f: never) => unknown) => build(schema, define, hooks)) as never,
  });

  return ((schema: StandardSchemaV1, define?: (f: never) => unknown) =>
    define ? build(schema, define) : chain(schema)) as unknown as FormFn<K, W>;
}
