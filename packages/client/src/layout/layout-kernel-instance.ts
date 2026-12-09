import {
  LAYOUT_EXPORT_NAMES,
  LayoutKernel,
  type LayoutExportName,
  type LayoutExports,
} from "@brr/domain";

type Call = (...args: number[]) => number;

function isMemory(value: unknown): value is WebAssembly.Memory {
  return value instanceof WebAssembly.Memory;
}

function isCall(value: unknown): value is Call {
  return typeof value === "function";
}

export async function layoutKernelOf(module: WebAssembly.Module): Promise<LayoutKernel> {
  return new LayoutKernel(layoutExportsOf(await WebAssembly.instantiate(module, {})));
}

export function layoutExportsOf(instance: WebAssembly.Instance): LayoutExports {
  const memory = instance.exports["memory"];
  if (!isMemory(memory)) throw new Error("module is not the brick-layout module (no memory)");
  const calls = new Map<LayoutExportName, Call>();
  for (const name of LAYOUT_EXPORT_NAMES) {
    const call = instance.exports[name];
    if (!isCall(call)) throw new Error(`module is not the brick-layout module (no ${name})`);
    calls.set(name, call);
  }
  const take = (name: LayoutExportName): Call => {
    const call = calls.get(name);
    if (!call) throw new Error(`module is not the brick-layout module (no ${name})`);
    return call;
  };
  const exports: LayoutExports = {
    memory,
    brr_layout_protocol: take("brr_layout_protocol"),
    brr_layout_words: take("brr_layout_words"),
    brr_layout_text: take("brr_layout_text"),
    brr_layout_floats: take("brr_layout_floats"),
    brr_layout_detail: take("brr_layout_detail"),
    brr_layout_plugins: take("brr_layout_plugins"),
    brr_layout_plugin_id: take("brr_layout_plugin_id"),
    brr_layout_plugin_format: take("brr_layout_plugin_format"),
    brr_layout_plugin_load: take("brr_layout_plugin_load"),
    brr_layout_plugin_unload: take("brr_layout_plugin_unload"),
    brr_layout_out: take("brr_layout_out"),
    brr_layout_part_load: take("brr_layout_part_load"),
    brr_layout_part_unload: take("brr_layout_part_unload"),
    brr_layout_place_part: take("brr_layout_place_part"),
    brr_layout_unplace_part: take("brr_layout_unplace_part"),
    brr_layout_propose: take("brr_layout_propose"),
    brr_layout_propose_held: take("brr_layout_propose_held"),
    brr_layout_count_held: take("brr_layout_count_held"),
    brr_layout_count_held_poses: take("brr_layout_count_held_poses"),
    brr_layout_clearance_new: take("brr_layout_clearance_new"),
    brr_layout_clearance_drop: take("brr_layout_clearance_drop"),
    brr_layout_clearance_count: take("brr_layout_clearance_count"),
    brr_layout_clearance_truncate: take("brr_layout_clearance_truncate"),
    brr_layout_clearance_add: take("brr_layout_clearance_add"),
    brr_layout_track_kit_new: take("brr_layout_track_kit_new"),
    brr_layout_track_kit_drop: take("brr_layout_track_kit_drop"),
    brr_layout_closure_begin: take("brr_layout_closure_begin"),
    brr_layout_closure_advance: take("brr_layout_closure_advance"),
    brr_layout_closure_answer: take("brr_layout_closure_answer"),
    brr_layout_closure_drop: take("brr_layout_closure_drop"),
    brr_layout_out_floats: take("brr_layout_out_floats"),
    brr_layout_guideway_new: take("brr_layout_guideway_new"),
    brr_layout_guideway_refused: take("brr_layout_guideway_refused"),
    brr_layout_guideway_drop: take("brr_layout_guideway_drop"),
    brr_layout_envelope_new: take("brr_layout_envelope_new"),
    brr_layout_envelope_size: take("brr_layout_envelope_size"),
    brr_layout_envelope_check: take("brr_layout_envelope_check"),
    brr_layout_envelope_resume: take("brr_layout_envelope_resume"),
    brr_layout_envelope_outline: take("brr_layout_envelope_outline"),
    brr_layout_envelope_drop: take("brr_layout_envelope_drop"),
    brr_layout_lattice_new: take("brr_layout_lattice_new"),
    brr_layout_lattice_drop: take("brr_layout_lattice_drop"),
    brr_layout_lattice_classes: take("brr_layout_lattice_classes"),
    brr_layout_lattice_load: take("brr_layout_lattice_load"),
    brr_layout_lattice_unload: take("brr_layout_lattice_unload"),
    brr_layout_lattice_pin: take("brr_layout_lattice_pin"),
    brr_layout_volumes_new: take("brr_layout_volumes_new"),
    brr_layout_volumes_drop: take("brr_layout_volumes_drop"),
    brr_layout_volumes_load: take("brr_layout_volumes_load"),
    brr_layout_volumes_unload: take("brr_layout_volumes_unload"),
    brr_layout_volumes_body: take("brr_layout_volumes_body"),
    brr_layout_volumes_body_unload: take("brr_layout_volumes_body_unload"),
    brr_layout_volumes_item: take("brr_layout_volumes_item"),
    brr_layout_volumes_classes: take("brr_layout_volumes_classes"),
    brr_layout_volumes_add: take("brr_layout_volumes_add"),
    brr_layout_volumes_remove: take("brr_layout_volumes_remove"),
    brr_layout_volumes_clear: take("brr_layout_volumes_clear"),
    brr_layout_volumes_withhold: take("brr_layout_volumes_withhold"),
    brr_layout_volumes_first_overlap: take("brr_layout_volumes_first_overlap"),
    brr_layout_volumes_overlap_at: take("brr_layout_volumes_overlap_at"),
    brr_layout_volumes_zones: take("brr_layout_volumes_zones"),
    brr_layout_volumes_blocking: take("brr_layout_volumes_blocking"),
    brr_layout_volumes_name_blocker: take("brr_layout_volumes_name_blocker"),
    brr_layout_volumes_pushes_in: take("brr_layout_volumes_pushes_in"),
    brr_layout_volumes_resting_on: take("brr_layout_volumes_resting_on"),
    brr_layout_volumes_standing_cell: take("brr_layout_volumes_standing_cell"),
    brr_layout_volumes_overlapping_parts: take("brr_layout_volumes_overlapping_parts"),
    brr_layout_volumes_placed_parts: take("brr_layout_volumes_placed_parts"),
    brr_layout_volumes_footprints_meeting: take("brr_layout_volumes_footprints_meeting"),
    brr_layout_sparse_new: take("brr_layout_sparse_new"),
    brr_layout_sparse_drop: take("brr_layout_sparse_drop"),
    brr_layout_sparse_classes: take("brr_layout_sparse_classes"),
    brr_layout_sparse_load: take("brr_layout_sparse_load"),
    brr_layout_sparse_unload: take("brr_layout_sparse_unload"),
    brr_layout_sparse_pin: take("brr_layout_sparse_pin"),
    brr_layout_sparse_insert: take("brr_layout_sparse_insert"),
    brr_layout_sparse_remove: take("brr_layout_sparse_remove"),
    brr_layout_sparse_clear: take("brr_layout_sparse_clear"),
    brr_layout_sparse_changed: take("brr_layout_sparse_changed"),
    brr_layout_sparse_count: take("brr_layout_sparse_count"),
    brr_layout_sparse_mates: take("brr_layout_sparse_mates"),
    brr_layout_sparse_joins: take("brr_layout_sparse_joins"),
    brr_layout_sparse_propose: take("brr_layout_sparse_propose"),
    brr_layout_lattice_insert: take("brr_layout_lattice_insert"),
    brr_layout_lattice_remove: take("brr_layout_lattice_remove"),
    brr_layout_lattice_clear: take("brr_layout_lattice_clear"),
    brr_layout_lattice_count: take("brr_layout_lattice_count"),
    brr_layout_lattice_mates: take("brr_layout_lattice_mates"),
    brr_layout_lattice_propose: take("brr_layout_lattice_propose"),
    brr_layout_rest_new: take("brr_layout_rest_new"),
    brr_layout_rest_drop: take("brr_layout_rest_drop"),
    brr_layout_rest_load: take("brr_layout_rest_load"),
    brr_layout_rest_unload: take("brr_layout_rest_unload"),
    brr_layout_rest_insert: take("brr_layout_rest_insert"),
    brr_layout_rest_remove: take("brr_layout_rest_remove"),
    brr_layout_rest_clear: take("brr_layout_rest_clear"),
    brr_layout_rest_query: take("brr_layout_rest_query"),
    brr_layout_rest_levels: take("brr_layout_rest_levels"),
    brr_layout_network_clear: take("brr_layout_network_clear"),
    brr_layout_network_insert: take("brr_layout_network_insert"),
    brr_layout_network_remove: take("brr_layout_network_remove"),
    brr_layout_network_remove_owner: take("brr_layout_network_remove_owner"),
    brr_layout_network_hold: take("brr_layout_network_hold"),
    brr_layout_network_propose: take("brr_layout_network_propose"),
    brr_layout_network_count: take("brr_layout_network_count"),
    brr_layout_network_mates: take("brr_layout_network_mates"),
    brr_layout_network_joins_part: take("brr_layout_network_joins_part"),
    brr_layout_network_open_ends: take("brr_layout_network_open_ends"),
    brr_layout_network_partner: take("brr_layout_network_partner"),
    brr_layout_network_point: take("brr_layout_network_point"),
    brr_layout_network_joins: take("brr_layout_network_joins"),
    brr_layout_network_members: take("brr_layout_network_members"),
    brr_layout_kind: take("brr_layout_kind"),
    brr_layout_lattice: take("brr_layout_lattice"),
    brr_layout_place: take("brr_layout_place"),
    brr_layout_unplace: take("brr_layout_unplace"),
    brr_layout_clear: take("brr_layout_clear"),
    brr_layout_hold: take("brr_layout_hold"),
    brr_layout_release: take("brr_layout_release"),
    brr_layout_snap: take("brr_layout_snap"),
    brr_layout_candidates: take("brr_layout_candidates"),
    brr_layout_solids_reset: take("brr_layout_solids_reset"),
    brr_layout_part_solid: take("brr_layout_part_solid"),
    brr_layout_solids_cross: take("brr_layout_solids_cross"),
  };
  return exports;
}
