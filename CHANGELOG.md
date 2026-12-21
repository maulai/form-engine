# Changelog

## 0.1.1

- After a successful save the saved values are the new baseline. An inline form that navigates in
  `onSuccess` no longer triggers the leave-page prompt, and a dialog with `afterSubmit: "keep"` closes
  without asking to discard. What was typed while saving stays a change. In bulk editing the sent
  fields count as shared by all records afterwards.
- `api.reset()` goes back to the last saved values, not to the record the form opened with.
- Inline forms take over a refetched record after a save: equal values change nothing, others reload
  on the same panel. New: `controller.refresh(input)`, `store.rebase(initial)`.

## 0.1.0

First release: declarative, headless forms for React.

- Core: spec, rules, store, controller; React binding: kit contract, renderer, hooks.
- Lists with pickers, effects, unique values, read-only view, autosave.
- Data hooks: `.load` (a dialog loads its record from an id), the context hook with `select`,
  `loadFailed` (error with retry, optional `LoadError` in the kit) and `unavailable`.
- Bulk editing: `<Form.Bulk records>`; shared values show, differing ones start empty,
  only what the user sets is validated and sent.
- `.inherits()` (kit: `Inherited`), `.revealable()`, panels with a sidebar picker, `RowFactory` for shared columns.
- A list with a picker shows the default add button only with an explicit `add`.
- Nothing is written below a `null` object: a block switched off stays off.
