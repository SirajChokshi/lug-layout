import {
  keepSetupChecklistOffline,
  findSetupChecklist,
  followedPlanId,
  listSetupChecklists,
  setupChecklistOfflineReady,
  setupChecklistError,
  setupChecklistUrl,
  type IEditor,
  type IPlanService,
  type IPlanSheetService,
  type ISheetSets,
  type PlanRegion,
} from "@brr/client";
import { useState } from "react";

export function SetupChecklistEntry({
  editor,
  plans,
  sheets,
  sheetSets,
  plan,
}: {
  readonly editor: IEditor;
  readonly plans: IPlanService;
  readonly sheets: IPlanSheetService;
  readonly sheetSets: ISheetSets;
  readonly plan: PlanRegion;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{
    readonly message: string;
    readonly href: string | null;
  } | null>(null);

  const open = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    let href: string | null = null;
    let moved = false;
    const unfollow = plans.onRenamed((renames) => {
      if (followedPlanId(plan.id, renames) !== plan.id) moved = true;
    });
    try {
      const before = editor.snapshot();
      const worldId = before.world?.id ?? null;
      if (worldId === null) {
        throw new Error("Save this world before opening its setup checklist.");
      }
      const needsSave = before.unsavedEdits || before.world?.save !== "saved";
      const ownsWorld = !before.readOnly || before.status === "stopped";
      if (ownsWorld && needsSave && !(await editor.saveWorld())) {
        throw new Error(
          "This world couldn't be saved. Try saving it again before leaving the editor.",
        );
      }
      if (editor.snapshot().world?.id !== worldId) {
        throw new Error(
          "Another world was opened. Open the setup checklist from that world's plan.",
        );
      }
      if (!navigator.onLine) {
        const saved = findSetupChecklist(await listSetupChecklists(), worldId, plan, plans.plans());
        if (saved !== null && (await setupChecklistOfflineReady())) {
          location.assign(setupChecklistUrl(saved.id));
          return;
        }
      }
      if (moved) {
        throw new Error("The plan changed while the checklist was being saved. Open it again.");
      }
      const id = await sheets.saveSetupChecklist(editor, worldId, plan.id, sheetSets);
      href = setupChecklistUrl(id);
      await keepSetupChecklistOffline();
      location.assign(href);
    } catch (error) {
      setProblem({
        message: setupChecklistError(error),
        href: navigator.onLine ? href : null,
      });
      setBusy(false);
    } finally {
      unfollow();
    }
  };

  return (
    <div className="setup-checklist-entry">
      <button
        type="button"
        data-action="setup-checklist"
        disabled={busy || sheetSets.loading() || plan.footprint.tables.length === 0}
        onClick={() => void open()}
      >
        {busy ? "Saving setup checklist…" : "Setup checklist"}
      </button>
      {problem !== null && (
        <p className="plan-errors" role="alert">
          {problem.message}
          {problem.href !== null && (
            <>
              {" "}
              <a href={problem.href}>Open the saved checklist</a>
            </>
          )}
        </p>
      )}
    </div>
  );
}
