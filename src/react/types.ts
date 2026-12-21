import type { ComponentType, ReactNode } from "react";
import type { Behavior, ErrorAdapter, Kind, SchemaAdapter, Size, Tone } from "../core";

/** A hint as the kit renders it: always an object. */
export interface HintView {
  readonly text: string;
  readonly tone?: Tone;
  readonly tooltip?: string;
}

/** A panel state as the kit renders it: state and tone always set. */
export interface PanelStatusView {
  readonly state: "complete" | "incomplete" | "empty";
  readonly tone: Tone;
  readonly hint?: string;
}

// ── field components ───────────────────────────────────────────────────────

/**
 * Props of a field component in the kit.
 * - The component renders the input only; label, hint and error come from `FieldFrame`.
 * - `value` is never `undefined` when the kind declares `empty`.
 */
export interface FieldProps<V, Config = undefined> {
  /** Unique per form instance; use it as the input's `id` (labels and focus rely on it). */
  readonly id: string;
  readonly value: V;
  /** The empty value of this path (schema adapter, else the kind's `empty`): what clearing the control writes. */
  readonly empty: V;
  readonly onChange: (value: V) => void;
  readonly onBlur: () => void;
  /** Also passed to the input, for kinds that render their label inline (checkbox, switch). */
  readonly label?: string;
  readonly placeholder?: string;
  readonly readOnly: boolean;
  readonly invalid: boolean;
  /**
   * Errors below this field's path, keyed relative to it (`{ "1": "…" }` for `to.1`, `{ de: "…" }` for `text.de`).
   * - For controls with parts (lists of values, one text per language): mark the part.
   * - The frame already shows the first of them; this is for the control itself.
   */
  readonly errors?: Readonly<Record<string, string>>;
  /** Bulk editing: the records differ here and the user has not set it (show "mixed" as placeholder). */
  readonly mixed?: boolean;
  readonly config: Config;
}

/**
 * A field while several records are edited at once (`<Form.Bulk records={…} />`).
 * - `"same"`: every record holds the value shown; `"mixed"`: they differ, the input is empty;
 *   `"set"`: the user's value goes to all `total` records.
 */
export interface BulkFieldView {
  readonly total: number;
  readonly state: "same" | "mixed" | "set";
  /** The records' values where they differ, most common first; `display` is the kind's read view, when it has one. */
  readonly values?: readonly { readonly value: unknown; readonly count: number; readonly display?: ReactNode }[];
  /** Back to every record's own value (`"set"`). */
  readonly onReset?: () => void;
  /** Empty the field for every record (`"same"` / `"mixed"`). */
  readonly onClear?: () => void;
}

/** Read view of a kind (used when the field is read-only and the kind provides one). */
export interface ReadProps<V, Config = undefined> {
  readonly id: string;
  readonly value: V;
  readonly label?: string;
  readonly config: Config;
}

/** A kind as the React kit registers it. */
export interface ReactKind<V = unknown, Params extends unknown[] = unknown[], Config = unknown> extends Kind<V, Params, Config> {
  readonly render: ComponentType<FieldProps<V, Config>>;
  readonly read?: ComponentType<ReadProps<V, Config>>;
  /** The component renders its label itself (checkbox, switch): `FieldFrame` gets none. */
  readonly labelInside?: boolean;
}

// ── layout components ──────────────────────────────────────────────────────

export interface DialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly trigger?: ReactNode;
  readonly title?: string;
  readonly description?: string;
  readonly size: Size;
  /** Panel navigation; when set, render the sidebar layout. */
  readonly nav?: ReactNode;
  /** Left column without panels (a picker); render the sidebar layout with it. */
  readonly aside?: ReactNode;
  readonly children: ReactNode;
  readonly footer: ReactNode;
}

export interface InlineProps {
  readonly title?: string;
  readonly description?: string;
  readonly nav?: ReactNode;
  /** Left column without panels (a picker); render it like the navigation. */
  readonly aside?: ReactNode;
  readonly children: ReactNode;
  readonly footer: ReactNode;
}

export interface PanelNavProps {
  readonly panels: readonly {
    readonly index: number;
    readonly name: string;
    /** Normalised state; a panel with an error is `incomplete` / `danger` with the `panelInvalid` hint. */
    readonly status?: PanelStatusView;
    readonly active: boolean;
    /** The panel contains a field with an error. */
    readonly invalid: boolean;
    /** The panel is a row of the list `lists[].key` (a `ListPanel`). */
    readonly list?: string;
    /** Remove this row (a `ListPanel` that allows it). */
    readonly onRemove?: () => void;
  }[];
  readonly onSelect: (index: number) => void;
  /**
   * The `ListPanel`s, in the order of the spec: their rows are the panels with `list === key`.
   * - `onAdd` appends a row and opens its panel; `onMove` reorders rows (row indexes, not panel indexes).
   */
  readonly lists?: readonly {
    readonly key: string;
    /** The list's `.label()`: heading of its group. */
    readonly label?: string;
    readonly addLabel?: string;
    readonly onAdd?: () => void;
    readonly onMove?: (from: number, to: number) => void;
  }[];
}

export interface SectionProps {
  readonly name?: string;
  readonly description?: string;
  readonly before?: ReactNode;
  readonly after?: ReactNode;
  /**
   * Field frames; lay them out in a grid, `wide` frames span the full width.
   * - How many columns is the kit's call (e.g. one in small dialogs, via a container query).
   * - Missing when no field is visible (a section with only `before` / `after`): render no grid.
   */
  readonly children?: ReactNode;
}

export interface FieldFrameProps {
  /** Id of the input; use it for `<label htmlFor>`. */
  readonly id: string;
  readonly kind: string;
  /** Where the field sits: in a section, or as a cell of a list (`as` = the list's presentation; `undefined` = kit default). */
  readonly place: "form" | "row";
  readonly as?: "table" | "cards" | "inline";
  readonly label?: string;
  readonly hint?: HintView;
  readonly error?: string;
  readonly required?: boolean;
  readonly wide: boolean;
  readonly readOnly: boolean;
  /**
   * Buttons next to the label: `.revealable()` fields that are still collapsed (Cc, Bcc).
   * - A collapsed field without `at` gets a frame with only its own action and no children.
   */
  readonly actions?: readonly { readonly label: string; readonly onClick: () => void }[];
  /** Bulk editing: the state across the records, with reset and clear (fields at form level only). */
  readonly bulk?: BulkFieldView;
  readonly children: ReactNode;
}

export interface RowsProps {
  readonly id: string;
  /** `as` from the spec; `undefined` = the kit's default. */
  readonly as?: "table" | "cards" | "inline";
  readonly label?: string;
  readonly hint?: HintView;
  /** Error of the list itself (e.g. "at least one"). */
  readonly error?: string;
  readonly wide: boolean;
  readonly readOnly: boolean;
  /** Column headers (static labels). */
  readonly columns: readonly { readonly key: string; readonly label?: string }[];
  readonly rows: readonly {
    /** Stable key; use it as React `key`. */
    readonly key: string;
    readonly index: number;
    /** One rendered cell per visible column (each a `FieldFrame`). */
    readonly cells: readonly { readonly key: string; readonly node: ReactNode }[];
    /** Errors of the row without a column. */
    readonly error?: string;
    readonly onRemove?: () => void;
  }[];
  readonly onAdd?: () => void;
  readonly addLabel: string;
  readonly empty?: string;
  /** Set when rows can be reordered. */
  readonly onMove?: (from: number, to: number) => void;
  /** Inline picker; render it above the rows. */
  readonly picker?: ReactNode;
  /** Content below the rows (totals). */
  readonly summary?: ReactNode;
  /** Bulk editing: the list as one value across the records (setting it replaces every record's list). */
  readonly bulk?: BulkFieldView;
}

export interface SubmitButtonProps {
  /** Id of the `<form>`; buttons outside the form element submit it via the `form` attribute. */
  readonly form: string;
  readonly label: string;
  readonly pending: boolean;
  /** A save just succeeded (shown for a moment). */
  readonly saved: boolean;
  /** The form's own labels for `pending` / `saved` ("Sending …", "Sent"); else the kit's. */
  readonly pendingLabel?: string;
  readonly savedLabel?: string;
  readonly destructive: boolean;
  readonly icon?: unknown;
  /** The form cannot be submitted (data loading, work in flight, `submit.disabled`). */
  readonly disabled: boolean;
  /** Why, when the form says so (show it as a tooltip). */
  readonly reason?: string;
}

export interface SummaryProps {
  readonly messages: readonly string[];
}

export interface ConfirmDialogProps {
  readonly open: boolean;
  readonly title: string;
  readonly message: string;
  readonly confirm: string;
  readonly cancel: string;
  readonly destructive: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

export interface PickerProps {
  readonly items: readonly {
    readonly key: string;
    readonly label: ReactNode;
    /** Second line (`caption` of the picker). */
    readonly caption?: ReactNode;
    /** Text to search in. */
    readonly text: string;
    /** Already in the list (`unique`) or blocked by the form (`itemDisabled`). */
    readonly disabled: boolean;
    /** Why it is disabled, when the form says so (show it as a tooltip or second line). */
    readonly reason?: string;
  }[];
  readonly onPick: (key: string) => void;
  readonly placement: "sidebar" | "inline";
  readonly placeholder?: string;
  readonly empty?: string;
  /** Entry that adds a row not taken from the items. */
  readonly custom?: { readonly label: string; readonly onAdd: () => void };
  /** Picking is not possible right now (also while the list is hidden). */
  readonly disabled: boolean;
  /** Why, when the form says so ("Choose a customer first"). */
  readonly reason?: string;
}

/** Loading the form's data failed (the context hook returned `loadFailed`). */
export interface LoadErrorProps {
  readonly message: string;
  /** Set when the hook offers a retry. */
  readonly retry?: () => void;
  readonly retryLabel: string;
}

/**
 * A field whose empty value inherits something (`.inherits()`).
 * - `"inherited"`: show `inherited` and an override action; put `id` on it (focus target).
 * - `"overridden"`: show `children` (the input) and an action back to the inherited value.
 */
export interface InheritedProps {
  readonly id: string;
  readonly mode: "inherited" | "overridden";
  readonly inherited: ReactNode;
  readonly readOnly: boolean;
  readonly onOverride: () => void;
  readonly onReset: () => void;
  readonly overrideLabel: string;
  readonly resetLabel: string;
  readonly children?: ReactNode;
}

export interface AutosaveStatusProps {
  readonly pending: boolean;
  readonly saved: boolean;
}

/** Every visual block the engine needs; the kit maps them to its UI library. */
export interface Layout {
  readonly Dialog: ComponentType<DialogProps>;
  readonly Inline: ComponentType<InlineProps>;
  readonly PanelNav: ComponentType<PanelNavProps>;
  readonly Section: ComponentType<SectionProps>;
  readonly FieldFrame: ComponentType<FieldFrameProps>;
  readonly Rows: ComponentType<RowsProps>;
  readonly SubmitButton: ComponentType<SubmitButtonProps>;
  readonly Summary: ComponentType<SummaryProps>;
  readonly ConfirmDialog: ComponentType<ConfirmDialogProps>;
  readonly AutosaveStatus: ComponentType<AutosaveStatusProps>;
  readonly Picker: ComponentType<PickerProps>;
  /** Placeholder while the form's data loads. */
  readonly Loading: ComponentType<object>;
  /** A field with `.inherits()`: the inherited value, or the input with a way back. */
  readonly Inherited: ComponentType<InheritedProps>;
  /** Instead of the fields when loading failed; without it the message shows as a `Summary`. */
  readonly LoadError?: ComponentType<LoadErrorProps>;
}

// ── texts ──────────────────────────────────────────────────────────────────

/** Every text the engine renders itself. */
export interface Messages {
  readonly submit: string;
  readonly add: string;
  readonly discardTitle: string;
  readonly discardMessage: string;
  readonly discardConfirm: string;
  readonly keepEditing: string;
  readonly confirmTitle: string;
  readonly confirmAction: string;
  /** Hint of a panel that contains an error. */
  readonly panelInvalid: string;
  /** `.inherits()`: leave the inherited value / go back to it. */
  readonly override: string;
  readonly useInherited: string;
  readonly cancel: string;
  /** Load error without a message of its own; the retry button. */
  readonly loadFailed: string;
  readonly retry: string;
}

export const defaultMessages: Messages = {
  submit: "Save",
  add: "Add",
  discardTitle: "Discard changes?",
  discardMessage: "Your changes have not been saved.",
  discardConfirm: "Discard",
  keepEditing: "Keep editing",
  confirmTitle: "Confirmation required",
  confirmAction: "Continue anyway",
  panelInvalid: "Check the highlighted fields",
  override: "Override",
  useInherited: "Use inherited",
  cancel: "Cancel",
  loadFailed: "The form could not be loaded.",
  retry: "Try again",
};

// ── kit ────────────────────────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ReactKinds = Record<string, ReactKind<any, any, any>>;

export interface KitOptions<K extends ReactKinds> {
  readonly kinds: K;
  readonly layout: Layout;
  readonly behavior?: Partial<Behavior>;
  readonly errors?: ErrorAdapter;
  readonly schema?: SchemaAdapter;
  readonly messages?: Partial<Messages>;
}

/** The kit as the renderer reads it (options with defaults applied). */
export interface Kit {
  readonly kinds: ReactKinds;
  readonly layout: Layout;
  readonly behavior?: Partial<Behavior>;
  readonly errors?: ErrorAdapter;
  readonly schema?: SchemaAdapter;
  readonly messages: Messages;
}
