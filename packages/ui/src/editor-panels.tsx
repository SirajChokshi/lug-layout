import { useDraftText } from "./use-draft-text.ts";
import { useTouchPress } from "./use-touch-press.ts";
import { TrainRename } from "./train-rename.tsx";
import {
  STUD_LDU,
  ZETA16_ORDER,
  altKeyName,
  effectivePlacementMode,
  commandActive,
  commandEnabled,
  sizeText,
  commandSpec,
  placementModeSwitchEnabled,
  replaceChoices,
  tallyText,
  type CommandId,
  type EditorActionId,
  type EditorSnapshot,
  type IContributorRoster,
  type IEditor,
  type ILayerService,
  type Lever,
  type ModelImportView,
  type PlaySnapshot,
  type SelectionItemView,
  type SelectionLabels,
  type SelectionLayer,
  type SelectionView,
  type ShellCommandId,
  type TrainSelectionView,
  type AssemblyView,
  type VehicleSelectionView,
} from "@brr/client";
import type { KitLibrary } from "@brr/schema/world";
import { downloadBlob } from "./download.ts";
import type { IconName } from "./icons/glyphs.ts";
import { Icon } from "./icons/icon.tsx";
import { PLATFORM, shortcutText } from "./keys.tsx";
import { commandLabel, historyCommandEnabled, useQueuedEdits } from "./command-menus.tsx";
import { InspectorSection } from "./inspector-section.tsx";
import { Menu } from "./menu.tsx";
import { CreditLinks } from "./site-chrome.tsx";
import { OwnerField } from "./builders.tsx";
import { ModelImportReport } from "./model-import-report.tsx";
import { SelectionJoins } from "./selection-joins.tsx";
import { SelectionColour } from "./selection-colour.tsx";
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type FormEvent,
  type ReactNode,
} from "react";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const DEGREES_PER_QUARTER_TURN = 90;
const FULL_TURN_DEGREES = 360;

export function degrees(rot: number): string {
  return `${rot * DEGREES_PER_QUARTER_TURN}°`;
}

export interface PanelProps {
  readonly editor: IEditor;
  readonly snapshot: EditorSnapshot;
}

function ToolButton({
  icon,
  label,
  command,
  hint,
  labelled = false,
  off,
  onClick,
  ...button
}: {
  readonly icon: IconName;
  readonly label: string;
  readonly command: CommandId;
  readonly hint?: string;
  readonly labelled?: boolean;
  readonly off?: boolean;
} & Omit<ComponentProps<"button">, "children" | "title" | "type">) {
  const keys = shortcutText(command);
  const tipId = useId();
  const touchPress = useTouchPress();
  return (
    <button
      type="button"
      className="tool-button"
      {...touchPress}
      aria-label={label}
      aria-keyshortcuts={keys}
      aria-describedby={tipId}
      aria-disabled={off || undefined}
      onClick={off ? undefined : onClick}
      {...button}
    >
      <Icon name={icon} />
      <span className={labelled ? "tool-label" : "visually-hidden"}>{label}</span>
      <span id={tipId} className="tool-tip" role="tooltip" aria-hidden="true">
        {label}
        <span className="key-hint">{` (${keys})${hint === undefined ? "" : `. ${hint}`}`}</span>
      </span>
    </button>
  );
}

const ANNOTATE_TOOLS: ReadonlyArray<{ readonly id: EditorActionId; readonly icon: IconName }> = [
  { id: "zone-tool", icon: "plan" },
  { id: "label-tool", icon: "text" },
  { id: "ruler-tool", icon: "ruler" },
  { id: "legend-tool", icon: "stats" },
];

function AnnotateMenu({
  snapshot,
  play,
  onEditorAction,
}: {
  readonly snapshot: EditorSnapshot;
  readonly play: PlaySnapshot;
  readonly onEditorAction: (id: EditorActionId, eventTimeMs: number) => void;
}) {
  const active = ANNOTATE_TOOLS.find(({ id }) => commandActive(id, snapshot));
  return (
    <Menu
      label="Annotate"
      trigger={{
        title: "Annotate: zones, labels, rulers and legends",
        active: active !== undefined,
        content: (
          <>
            <Icon name={active?.icon ?? "text"} />
            <span className="tool-label">Annotate</span>
            <Icon name="chevron" />
          </>
        ),
      }}
      items={() =>
        ANNOTATE_TOOLS.map(({ id }) => ({
          action: id,
          label: commandSpec(id).title,
          shortcut: shortcutText(id),
          checked: active?.id === id,
          disabled: !commandEnabled(id, snapshot, play),
          onSelect: () => {
            if (active?.id !== id) onEditorAction(id, performance.now());
          },
        }))
      }
    />
  );
}

export function PlacementToolbar({
  editor,
  snapshot,
  play,
  editing,
  onEditorAction,
  onShellCommand,
}: PanelProps & {
  readonly play: PlaySnapshot;
  readonly editing: boolean;
  readonly onEditorAction: (id: EditorActionId, eventTimeMs: number) => void;
  readonly onShellCommand: (id: ShellCommandId) => void;
}) {
  const { history } = snapshot;
  useQueuedEdits(editor);
  return (
    <div className="toolbar" role="toolbar" aria-label="Placement tools">
      {editing && (
        <>
          <ToolButton
            icon="select"
            label="Select"
            command="select-tool"
            labelled
            aria-pressed={snapshot.mode === "select"}
            onClick={() => editor.chooseItem(null)}
          />
          <ToolButton
            icon="track"
            label="Draw track"
            command="draw-track"
            labelled
            data-action="draw-track"
            aria-pressed={commandActive("draw-track", snapshot)}
            disabled={!commandEnabled("draw-track", snapshot, play)}
            onClick={(event) => onEditorAction("draw-track", event.timeStamp)}
          />
          <ToolButton
            icon="measure"
            label="Measure"
            command="measure"
            labelled
            data-action="measure"
            aria-pressed={commandActive("measure", snapshot)}
            disabled={!commandEnabled("measure", snapshot, play)}
            onClick={(event) => onEditorAction("measure", event.timeStamp)}
          />
          <AnnotateMenu snapshot={snapshot} play={play} onEditorAction={onEditorAction} />
          <span className="toolbar-divider" />
          <ToolButton
            icon="rotate"
            label="Rotate"
            command="rotate"
            hint={`Shift-click or ${shortcutText("rotate-back")} turns the other way`}
            disabled={!commandEnabled("rotate", snapshot, play)}
            onClick={(event) => editor.rotate(event.timeStamp, event.shiftKey ? -1 : 1)}
          />
          <PlacementModeSwitch
            snapshot={snapshot}
            enabled={placementModeSwitchEnabled(snapshot, play)}
            onEditorAction={onEditorAction}
          />
          <span className="toolbar-divider" />
          <ToolButton
            icon="delete"
            label="Delete"
            command="delete"
            off={!commandEnabled("delete", snapshot, play)}
            onClick={(event) => editor.deleteSelection(event.timeStamp)}
          />
          <ToolButton
            icon="undo"
            label={commandLabel("undo", history)}
            command="undo"
            data-action="undo"
            off={!historyCommandEnabled("undo", snapshot, play, editor)}
            onClick={(event) => editor.undo(event.timeStamp)}
          />
          <ToolButton
            icon="redo"
            label={commandLabel("redo", history)}
            command="redo"
            data-action="redo"
            off={!historyCommandEnabled("redo", snapshot, play, editor)}
            onClick={(event) => editor.redo(event.timeStamp)}
          />
          <span className="toolbar-divider" />
        </>
      )}
      <ToolButton
        icon="find"
        label="Find"
        command="open-palette"
        data-action="open-palette"
        onClick={() => onShellCommand("open-palette")}
      />
    </div>
  );
}

function PlacementModeSwitch({
  snapshot,
  enabled,
  onEditorAction,
}: {
  readonly snapshot: EditorSnapshot;
  readonly enabled: boolean;
  readonly onEditorAction: (id: EditorActionId, eventTimeMs: number) => void;
}) {
  const precise = snapshot.placementMode === "precise";
  const effective = effectivePlacementMode(snapshot.placementMode, snapshot.placementModeOverride);
  const held = effective !== snapshot.placementMode;
  const heldId = useId();
  const alt = altKeyName(PLATFORM);
  const [chord] = commandSpec("toggle-placement-mode").keys;
  return (
    <button
      type="button"
      role="switch"
      aria-label="Precise placement"
      className="tool-button placement-mode"
      aria-checked={precise}
      aria-describedby={held ? heldId : undefined}
      aria-keyshortcuts={chord?.key}
      disabled={!enabled}
      data-action="placement-mode"
      data-placement-mode={snapshot.placementMode}
      data-effective-mode={effective}
      data-held={held ? "" : undefined}
      title={`Precise placement (${shortcutText("toggle-placement-mode")}, or hold ${alt})`}
      onClick={(event) => onEditorAction("toggle-placement-mode", event.timeStamp)}
    >
      <Icon name="precise" />
      {held && (
        <span id={heldId} hidden>
          {effective === "precise" ? "Temporarily on" : "Temporarily off, magnetic"} while {alt} is
          held
        </span>
      )}
    </button>
  );
}

const WHOLE_STUDS = /^\s*-?\d+\s*$/u;

interface StudDraft {
  readonly text: string;
  readonly owner: string;
}

export function StudField({
  label,
  axis,
  value,
  owner,
  disabled,
  onCommit,
}: {
  readonly label: string;
  readonly axis?: string;
  readonly value: number;
  readonly owner: string;
  readonly disabled: boolean;
  readonly onCommit: (value: number, eventTimeMs: number) => void;
}) {
  const [draft, setDraft] = useState<StudDraft | null>(null);
  const discarding = useRef(false);
  const typed = draft?.owner === owner ? draft.text : null;
  const commit = (input: HTMLInputElement, eventTimeMs: number): void => {
    const discarded = discarding.current || !input.isConnected;
    discarding.current = false;
    setDraft(null);
    if (discarded || typed === null || !WHOLE_STUDS.test(typed)) return;
    const whole = Number(typed);
    if (Number.isSafeInteger(whole) && whole !== value) onCommit(whole, eventTimeMs);
  };
  return (
    <label className="selection-field">
      <span className="selection-field-label" aria-hidden="true">
        {axis ?? label}
      </span>
      <input
        type="number"
        aria-label={label}
        step={1}
        value={typed ?? String(value)}
        disabled={disabled}
        onChange={(event) => setDraft({ text: event.currentTarget.value, owner })}
        onWheel={(event) => {
          if (!event.currentTarget.matches(":focus")) return;
          discarding.current = true;
          event.currentTarget.blur();
        }}
        onBlur={(event) => commit(event.currentTarget, event.timeStamp)}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit(event.currentTarget, event.timeStamp);
          if (event.key === "Escape") setDraft(null);
        }}
      />
    </label>
  );
}

const QUARTER_TURNS = [0, 1, 2, 3] as const;
const LISTED_ITEMS = 3;

function itemsText(labels: ReadonlyArray<string>): string {
  const counts = new Map<string, number>();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  const listed = [...counts]
    .toSorted(([, a], [, b]) => b - a)
    .map(([label, count]) => `${count > 1 ? `${count} × ` : ""}${label}`);
  const more = listed.length - LISTED_ITEMS;
  return [...listed.slice(0, LISTED_ITEMS), ...(more > 0 ? [`${more} more`] : [])].join(", ");
}

function partsText(parts: number): string {
  return `${integer.format(parts)} part${parts === 1 ? "" : "s"}`;
}

function AssemblyPath({
  editor,
  assembly,
}: {
  readonly editor: IEditor;
  readonly assembly: AssemblyView;
}) {
  if (assembly.path.length < 2) return null;
  const last = assembly.path.length - 1;
  return (
    <nav className="assembly-path" aria-label="Where this piece sits">
      <ol>
        {assembly.path.map((step, at) => (
          <li key={step.node}>
            {at === last ? (
              <span aria-current="true">{step.label}</span>
            ) : (
              <button
                type="button"
                data-assembly-node={step.node}
                onClick={() => editor.selectInAssembly(step.node)}
              >
                {step.label}
              </button>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

function AssemblyChildren({
  editor,
  assembly,
}: {
  readonly editor: IEditor;
  readonly assembly: AssemblyView;
}) {
  if (assembly.children.length === 0) return null;
  const of = assembly.path.at(-1)?.label ?? "";
  return (
    <section className="assembly-children" aria-label={`Pieces of ${of}`}>
      <h3>Pieces ({assembly.children.length})</h3>
      <ul>
        {assembly.children.map((child) => (
          <li key={child.node}>
            <button
              type="button"
              data-assembly-node={child.node}
              onClick={() => editor.selectInAssembly(child.node)}
            >
              <span className="assembly-child-name">{child.label}</span>
              <span className="assembly-child-meta">
                {child.kind === "vehicle" ? "vehicle · " : ""}
                {partsText(child.parts)}
                {child.pieces > 0
                  ? ` · ${child.pieces} ${child.pieces === 1 ? "piece" : "pieces"}`
                  : ""}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function lowestPlates(members: ReadonlyArray<SelectionItemView>): number {
  return Math.min(
    ...members.flatMap((member) =>
      member.kind === "train" || member.kind === "vehicle" ? [] : [member.yPlates],
    ),
  );
}

function couplersText({ front, rear }: VehicleSelectionView["couplers"]): string {
  if (front && rear) return "front and rear";
  if (front) return "front only";
  return rear ? "rear only" : "none";
}

function VehicleFacts({ vehicle }: { readonly vehicle: VehicleSelectionView }) {
  return (
    <dl>
      <div>
        <dt>Vehicle</dt>
        <dd>{vehicle.label}</dd>
      </div>
      <div>
        <dt>In train</dt>
        <dd>
          {vehicle.position} of {vehicle.count}, {vehicle.train}
        </dd>
      </div>
      <div>
        <dt>Faces</dt>
        <dd>{vehicle.reversed ? "backward" : "forward"}</dd>
      </div>
      <div>
        <dt>Couplers</dt>
        <dd>{couplersText(vehicle.couplers)}</dd>
      </div>
    </dl>
  );
}

function TrainFacts({ train }: { readonly train: TrainSelectionView }) {
  return (
    <dl>
      <div>
        <dt>Train</dt>
        <dd>{train.label}</dd>
      </div>
      <div>
        <dt>Stands</dt>
        <dd>on the rails</dd>
      </div>
      <div>
        <dt>Vehicles</dt>
        <dd>{train.vehicles}</dd>
      </div>
      <div>
        <dt>Length (studs)</dt>
        <dd>{Math.round(train.lengthLdu / STUD_LDU)}</dd>
      </div>
    </dl>
  );
}

function quoted(names: ReadonlyArray<string>): string {
  return names.map((name) => `"${name}"`).join(", ");
}

function groupingText({ groups, loose }: SelectionView): string | null {
  if (groups.length === 0) return null;
  const named = `${groups.length === 1 ? "Group" : "Groups"} ${quoted(groups)}`;
  return loose === 0 ? named : `${named} and ${loose} more`;
}

function selectionMeta(selection: SelectionView, size: string, items: string): string {
  const { primary, members } = selection;
  if (members.length > 1) return `${size} · ${items}`;
  if (primary.kind !== "track") return size;
  return `Track piece · heading ${(primary.heading * FULL_TURN_DEGREES) / ZETA16_ORDER}° · ${size}`;
}

function KitSaver({ editor, disabled }: { readonly editor: IEditor; readonly disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [library, setLibrary] = useState<KitLibrary>("personal");
  const opener = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (open || !refocus.current) return;
    refocus.current = false;
    opener.current?.focus();
  }, [open]);
  const close = (byKey: boolean): void => {
    refocus.current = byKey;
    setName("");
    setLibrary("personal");
    setOpen(false);
  };
  if (!open) {
    return (
      <button
        ref={opener}
        type="button"
        className="selection-kit-open"
        data-action="save-kit-open"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        Save as kit…
      </button>
    );
  }
  const onSave = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    void editor
      .saveKit(name, library)
      .then((file) => {
        if (!file) return;
        const focus = document.activeElement;
        close(focus === document.body || form.current?.contains(focus) === true);
        if (library === "club") {
          downloadBlob(file.fileName, new Blob([file.bytes.slice()], { type: "application/zip" }));
        }
      })
      .finally(() => setSaving(false));
  };
  return (
    <form
      ref={form}
      className="selection-kit"
      aria-label="Save selection as kit"
      onSubmit={onSave}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        if (!saving) close(true);
      }}
    >
      <input
        type="text"
        value={name}
        maxLength={editor.worldNameMaxLength}
        placeholder="Kit name"
        aria-label="Kit name"
        autoFocus
        disabled={disabled}
        onChange={(event) => setName(event.currentTarget.value)}
      />
      <select
        aria-label="Kit library"
        value={library}
        disabled={disabled}
        onChange={(event) => setLibrary(event.currentTarget.value === "club" ? "club" : "personal")}
      >
        <option value="personal">Personal</option>
        <option value="club">Club</option>
      </select>
      <button type="button" disabled={saving} onClick={(event) => close(event.detail === 0)}>
        Cancel
      </button>
      <button
        type="submit"
        className="button-primary"
        data-action="save-kit"
        disabled={disabled || saving || name.trim() === ""}
      >
        Save kit
      </button>
    </form>
  );
}

function ReplaceWith({
  editor,
  snapshot,
  item,
}: {
  readonly editor: IEditor;
  readonly snapshot: EditorSnapshot;
  readonly item: string;
}) {
  const [to, setTo] = useState("");
  const choices = replaceChoices(snapshot.catalog, item);
  if (choices.length === 0) return null;
  const chosen = choices.some((choice) => choice.id === to) ? to : "";
  const onReplace = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (chosen !== "") editor.replaceCopiesWith(item, chosen, event.timeStamp);
  };
  return (
    <form
      className="selection-actions selection-replace"
      aria-label="Replace with another"
      onSubmit={onReplace}
    >
      <select
        aria-label="Replace every placed copy with"
        value={chosen}
        disabled={snapshot.readOnly}
        onChange={(event) => setTo(event.currentTarget.value)}
      >
        <option value="">Replace with…</option>
        {choices.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.label}
          </option>
        ))}
      </select>
      <button
        type="submit"
        data-action="replace-with"
        disabled={snapshot.readOnly || chosen === ""}
      >
        Replace every copy
      </button>
    </form>
  );
}

function SelectedModelReport({ view }: { readonly view: ModelImportView | undefined }) {
  if (!view?.report) return null;
  return (
    <div className="selection-import" data-item={view.item ?? ""}>
      <p className="selection-import-file">From {view.file}</p>
      <ModelImportReport view={view} />
    </div>
  );
}

interface LabelFieldsProps {
  readonly editor: IEditor;
  readonly roster: IContributorRoster;
  readonly labels: SelectionLabels;
  readonly disabled: boolean;
}

function LabelFields({ editor, roster, labels, disabled }: LabelFieldsProps) {
  const name = useDraftText(labels.name ?? "", (draft, eventTimeMs) =>
    editor.labelSelection({ name: draft }, eventTimeMs),
  );
  const named = labels.target !== "models";
  return (
    <div className="selection-labels">
      {named && (
        <label className="selection-field">
          <span className="selection-field-label">
            {labels.target === "group" ? "Group name" : "Name"}
          </span>
          <input
            type="text"
            placeholder={labels.unnamed}
            maxLength={editor.worldNameMaxLength}
            disabled={disabled}
            {...name}
          />
        </label>
      )}
      <OwnerField
        roster={roster}
        owner={labels.owner}
        mixed={labels.mixedOwners}
        fromGroup={labels.fromGroup === true}
        {...(labels.groupMembers ? { groupMembers: labels.groupMembers } : {})}
        disabled={disabled}
        onChange={(owner, timeStamp) => editor.labelSelection({ owner }, timeStamp)}
      />
    </div>
  );
}

const MIXED_LAYERS = "";

function SelectionLayerField({
  editor,
  layers,
  current,
  disabled,
}: {
  readonly editor: Pick<IEditor, "moveSelectionToLayer">;
  readonly layers: ILayerService;
  readonly current: SelectionLayer;
  readonly disabled: boolean;
}) {
  const table = useSyncExternalStore(
    (listener) => layers.subscribe(listener),
    () => layers.table(),
  );
  const parts = table.layers.filter((layer) => layer.kind === "parts");
  if (parts.length < 2) return null;
  return (
    <label className="property-row">
      <span className="property-label">Layer</span>
      <select
        data-field="selection-layer"
        value={current.kind === "one" ? String(current.layer) : MIXED_LAYERS}
        disabled={disabled}
        onChange={(event) =>
          editor.moveSelectionToLayer(Number(event.target.value), event.timeStamp)
        }
      >
        {current.kind === "mixed" && (
          <option value={MIXED_LAYERS} disabled>
            Several layers
          </option>
        )}
        {parts.map((layer) => (
          <option key={layer.id} value={String(layer.id)} disabled={layer.locked}>
            {layer.visible ? layer.name : `${layer.name} (hidden)`}
          </option>
        ))}
      </select>
    </label>
  );
}

function setLeversText(levers: ReadonlyArray<Lever>): string {
  const branching = levers.filter((lever) => lever === "branching").length;
  if (levers.length === 1) return `Set ${levers[0] ?? "straight"}`;
  return `${levers.length - branching} set straight, ${branching} set branching`;
}

function swapHandTitle(otherHands: ReadonlyArray<string>): string {
  const [only] = otherHands;
  return only !== undefined && otherHands.length === 1
    ? `Swap for ${only}`
    : "Select one switch to swap its hand";
}

function throwText(levers: ReadonlyArray<Lever>): string {
  if (levers.length !== 1) return "Throw";
  return levers[0] === "branching" ? "Throw to straight" : "Throw to branching";
}

const GROUPING: ReadonlyArray<{ readonly id: EditorActionId; readonly icon: IconName }> = [
  { id: "group", icon: "group" },
  { id: "ungroup", icon: "ungroup" },
];

export function SelectionPanel({
  editor,
  snapshot,
  play,
  roster,
  layers,
  onEditorAction,
}: PanelProps & {
  readonly play: PlaySnapshot;
  readonly layers: ILayerService;
  readonly roster: IContributorRoster;
  readonly onEditorAction: (id: EditorActionId, eventTimeMs: number) => void;
}) {
  const { selection } = snapshot;
  if (!selection) return null;
  const { primary, members, tally, movable, pivotStuds } = selection;
  const single = members.length === 1;
  const placed = movable && primary.kind !== "child";
  const poseEditable = commandEnabled("nudge-right", snapshot, play);
  const height = lowestPlates(members);
  const action = (id: EditorActionId, enabled = commandEnabled(id, snapshot, play)) => ({
    disabled: !enabled,
    onClick: (event: { readonly timeStamp: number }) => onEditorAction(id, event.timeStamp),
  });
  const size = sizeText(selection.size);
  const items = itemsText(members.map((member) => member.label));
  const owner = pivotStuds
    ? `${primary.item} ${members.length} ${pivotStuds.x} ${pivotStuds.z}`
    : primary.item;
  const grouping = groupingText(selection);
  const groupActions = placed
    ? GROUPING.filter(({ id }) => commandEnabled(id, snapshot, play))
    : [];
  const levers = members.flatMap((member) =>
    member.kind === "track" && member.lever !== null ? [member.lever] : [],
  );
  const otherHands = members.flatMap((member) =>
    member.kind === "track" && member.otherHand !== null ? [member.otherHand] : [],
  );
  const takesOut = primary.kind === "child";
  return (
    <InspectorSection
      title="Selection"
      className="inspector selection-panel"
      actions={
        groupActions.length > 0
          ? groupActions.map(({ id, icon }) => (
              <ToolButton
                key={id}
                icon={icon}
                label={commandSpec(id).title}
                command={id}
                data-action={id}
                onClick={(event) => onEditorAction(id, event.timeStamp)}
              />
            ))
          : undefined
      }
    >
      {primary.kind === "train" && single ? (
        <TrainFacts train={primary} />
      ) : primary.kind === "vehicle" ? (
        <VehicleFacts vehicle={primary} />
      ) : (
        <>
          {primary.kind === "child" && <AssemblyPath editor={editor} assembly={primary.assembly} />}
          <p className="selection-name">{single ? items : tallyText(tally)}</p>
          {primary.kind === "child" && (
            <p className="selection-group">
              Part of {primary.of}. Click it again to select all of {primary.of}, or take it out to
              place it on its own.
            </p>
          )}
          {snapshot.takingOut !== null && (
            <p className="selection-group" role="status">
              {snapshot.takingOut}
            </p>
          )}
          {grouping !== null && <p className="selection-group">{grouping}</p>}
          <p className="selection-meta">{selectionMeta(selection, size, items)}</p>
          {members.some((member) => member.kind === "model" || member.kind === "child") && (
            <div className="selection-actions">
              <button
                type="button"
                data-action="look-inside"
                disabled={snapshot.insideView === "loading"}
                onClick={() => void editor.lookInsideSelected()}
              >
                {snapshot.insideView === "loading" ? "Hiding upper pieces…" : "Look inside"}
              </button>
            </div>
          )}
          {snapshot.insideViewMessage !== null && (
            <p className="selection-group" role="status">
              {snapshot.insideViewMessage}
            </p>
          )}
          {snapshot.selectionJoins !== null && <SelectionJoins joins={snapshot.selectionJoins} />}
          {levers.length > 0 && (
            <p className="selection-switch" data-lever={levers.join(" ")}>
              {setLeversText(levers)}
            </p>
          )}
          {single && primary.kind === "model" && (
            <SelectedModelReport view={snapshot.importReports.get(primary.item)} />
          )}
        </>
      )}
      {selection.labels && (
        <LabelFields
          key={`${selection.labels.target} ${primary.item} ${members.length} ${selection.box.minX} ${selection.box.minY} ${selection.box.minZ}`}
          editor={editor}
          roster={roster}
          labels={selection.labels}
          disabled={snapshot.readOnly || snapshot.status !== "ready" || snapshot.gesture !== null}
        />
      )}
      {placed && (
        <div className="selection-properties">
          {pivotStuds && (
            <>
              <div className="property-row">
                <span className="property-label">Position</span>
                <div className="selection-position">
                  <StudField
                    label="X studs"
                    axis="X"
                    value={pivotStuds.x}
                    owner={owner}
                    disabled={!poseEditable}
                    onCommit={(x, time) => editor.moveSelectionTo(x, pivotStuds.z, time)}
                  />
                  <StudField
                    label="Z studs"
                    axis="Z"
                    value={pivotStuds.z}
                    owner={owner}
                    disabled={!poseEditable}
                    onCommit={(z, time) => editor.moveSelectionTo(pivotStuds.x, z, time)}
                  />
                </div>
              </div>
              <div className="property-row">
                <span className="property-label">Height</span>
                <output aria-label="Height">
                  {height} plate{height === 1 ? "" : "s"}
                </output>
              </div>
              <div className="property-row" role="group" aria-label="Rotation">
                <span className="property-label">Rotation</span>
                <div className="segmented">
                  {single && primary.kind === "model" ? (
                    QUARTER_TURNS.map((rot) => (
                      <button
                        key={rot}
                        type="button"
                        aria-pressed={primary.rot === rot}
                        disabled={!poseEditable}
                        onClick={(event) => editor.turnSelectedModelTo(rot, event.timeStamp)}
                      >
                        {degrees(rot)}
                      </button>
                    ))
                  ) : (
                    <>
                      <button type="button" {...action("rotate-back", poseEditable)}>
                        Turn back <kbd>{shortcutText("rotate-back")}</kbd>
                      </button>
                      <button type="button" {...action("rotate", poseEditable)}>
                        Turn <kbd>{shortcutText("rotate")}</kbd>
                      </button>
                    </>
                  )}
                </div>
              </div>
            </>
          )}
          <SelectionColour
            editor={editor}
            disabled={
              snapshot.readOnly ||
              snapshot.status !== "ready" ||
              snapshot.gesture !== null ||
              snapshot.mode !== "select"
            }
          />
          {selection.layer && (
            <SelectionLayerField
              editor={editor}
              layers={layers}
              current={selection.layer}
              disabled={!poseEditable}
            />
          )}
        </div>
      )}
      {single && (primary.kind === "train" || primary.kind === "vehicle") && (
        <div className="selection-actions" role="group" aria-label="Train">
          {primary.kind === "train" && primary.renamable && (
            <TrainRename
              train={primary.slot}
              name={primary.label}
              named={primary.named}
              disabled={snapshot.readOnly}
              onRename={(name, eventTimeMs) => editor.renameSelectedTrain(name, eventTimeMs)}
            />
          )}
          <button type="button" data-action="turn-round" {...action("rotate")}>
            Turn round <kbd>{shortcutText("rotate")}</kbd>
          </button>
          {primary.kind === "vehicle" && (
            <>
              <button
                type="button"
                data-action="vehicle-toward-front"
                disabled={snapshot.readOnly || primary.position === 1}
                onClick={(event) => editor.moveSelectedVehicle("front", event.timeStamp)}
              >
                Toward front
              </button>
              <button
                type="button"
                data-action="vehicle-toward-rear"
                disabled={snapshot.readOnly || primary.position === primary.count}
                onClick={(event) => editor.moveSelectedVehicle("rear", event.timeStamp)}
              >
                Toward rear
              </button>
            </>
          )}
        </div>
      )}
      {single && primary.kind === "vehicle" && primary.count > 1 && (
        <div className="selection-actions" role="group" aria-label="Uncouple">
          <button
            type="button"
            data-action="uncouple-ahead"
            disabled={snapshot.readOnly || primary.position === 1}
            onClick={(event) => editor.uncoupleSelectedVehicle("front", event.timeStamp)}
          >
            Uncouple ahead
          </button>
          <button
            type="button"
            data-action="uncouple-behind"
            disabled={snapshot.readOnly || primary.position === primary.count}
            onClick={(event) => editor.uncoupleSelectedVehicle("rear", event.timeStamp)}
          >
            Uncouple behind
          </button>
        </div>
      )}
      {(levers.length > 0 || otherHands.length > 0 || takesOut) && (
        <div className="selection-actions">
          {levers.length > 0 && (
            <button type="button" data-action="throw-switch" {...action("throw-switch")}>
              {throwText(levers)}
            </button>
          )}
          {otherHands.length > 0 && (
            <button
              type="button"
              data-action="flip-switch"
              title={swapHandTitle(otherHands)}
              {...action("flip-switch")}
            >
              Swap hand
            </button>
          )}
          {takesOut && (
            <button
              type="button"
              data-action="take-out"
              disabled={snapshot.readOnly || snapshot.takingOut !== null}
              onClick={(event) => void editor.takeOutSelected(event.timeStamp)}
            >
              Take out
            </button>
          )}
        </div>
      )}
      {selection.putBack && selection.putBack.length > 0 && (
        <div
          className="selection-actions selection-put-back"
          role="group"
          aria-label="Put back into set"
        >
          {selection.putBack.map((choice) => (
            <button
              key={choice.key}
              type="button"
              data-action="put-back"
              disabled={
                snapshot.readOnly || snapshot.takingOut !== null || snapshot.gesture !== null
              }
              onClick={(event) => void editor.putBackSelected(choice.key, event.timeStamp)}
            >
              {choice.label}
            </button>
          ))}
        </div>
      )}
      {single && (primary.kind === "model" || primary.kind === "track") && (
        <ReplaceWith editor={editor} snapshot={snapshot} item={primary.item} />
      )}
      {placed && (
        <KitSaver
          editor={editor}
          disabled={snapshot.status !== "ready" || snapshot.storageError !== null}
        />
      )}
      {single && (primary.kind === "model" || primary.kind === "child") && primary.assembly && (
        <AssemblyChildren editor={editor} assembly={primary.assembly} />
      )}
    </InspectorSection>
  );
}

export function InsideViewPanel({
  editor,
  snapshot,
}: {
  readonly editor: IEditor;
  readonly snapshot: EditorSnapshot;
}) {
  if (snapshot.insideView !== "on") return null;
  return (
    <InspectorSection title="Inside view" className="inspector inside-view-panel">
      <p className="selection-group">
        Upper pieces are hidden. The saved layout and parts list still include them.
      </p>
      <div className="selection-actions">
        <button
          type="button"
          data-action="show-upper-parts"
          onClick={() => editor.showUpperParts()}
        >
          Show all pieces
        </button>
      </div>
    </InspectorSection>
  );
}

export function EditorFooter({
  disclaimer,
  children,
}: {
  readonly disclaimer: string;
  readonly children: ReactNode;
}) {
  return (
    <footer className="editor-footer">
      {children}
      <p className="status-legal">
        <span className="status-legal-text">{`${disclaimer} `}</span>
        <CreditLinks />
      </p>
    </footer>
  );
}
