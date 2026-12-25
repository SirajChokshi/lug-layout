type Numbers<Count extends number, Taken extends number[] = []> = Taken["length"] extends Count
  ? Taken
  : Numbers<Count, [...Taken, number]>;

export type LayoutCall<Parameters extends number> = (...args: Numbers<Parameters>) => number;

function isExportedMemory(value: unknown): value is { readonly buffer: ArrayBuffer } {
  return (
    typeof value === "object" &&
    value !== null &&
    "buffer" in value &&
    value.buffer instanceof ArrayBuffer
  );
}

function takes<Parameters extends number>(
  value: unknown,
  parameters: Parameters,
): value is LayoutCall<Parameters> {
  return typeof value === "function" && value.length === parameters;
}

export type LayoutExports = ReturnType<typeof layoutExportsFrom>;

export function layoutExportsFrom(instance: Readonly<Record<string, unknown>>) {
  const memory = instance["memory"];
  if (!isExportedMemory(memory))
    throw new Error("module is not the brick-layout module (no memory)");
  const take = <Parameters extends number>(
    name: `brr_layout_${string}`,
    parameters: Parameters,
  ): LayoutCall<Parameters> => {
    const call = instance[name];
    if (typeof call !== "function")
      throw new Error(`module is not the brick-layout module (no ${name})`);
    if (!takes(call, parameters))
      throw new Error(
        `the layout module's ${name} takes ${call.length} numbers, but this app passes ${parameters}`,
      );
    return call;
  };
  return {
    memory,
    brr_layout_protocol: take("brr_layout_protocol", 0),
    brr_layout_words: take("brr_layout_words", 1),
    brr_layout_text: take("brr_layout_text", 1),
    brr_layout_floats: take("brr_layout_floats", 1),
    brr_layout_detail: take("brr_layout_detail", 0),
    brr_layout_plugins: take("brr_layout_plugins", 0),
    brr_layout_plugin_id: take("brr_layout_plugin_id", 1),
    brr_layout_plugin_format: take("brr_layout_plugin_format", 1),
    brr_layout_shapes: take("brr_layout_shapes", 4),
    brr_layout_out: take("brr_layout_out", 0),
    brr_layout_part_load: take("brr_layout_part_load", 3),
    brr_layout_part_unload: take("brr_layout_part_unload", 2),
    brr_layout_place_part: take("brr_layout_place_part", 7),
    brr_layout_unplace_part: take("brr_layout_unplace_part", 1),
    brr_layout_propose: take("brr_layout_propose", 6),
    brr_layout_propose_held: take("brr_layout_propose_held", 13),
    brr_layout_count_held: take("brr_layout_count_held", 13),
    brr_layout_built_studs_up: take("brr_layout_built_studs_up", 2),
    brr_layout_tip_held: take("brr_layout_tip_held", 9),
    brr_layout_clearance_new: take("brr_layout_clearance_new", 0),
    brr_layout_clearance_drop: take("brr_layout_clearance_drop", 1),
    brr_layout_clearance_count: take("brr_layout_clearance_count", 1),
    brr_layout_clearance_truncate: take("brr_layout_clearance_truncate", 2),
    brr_layout_clearance_add: take("brr_layout_clearance_add", 3),
    brr_layout_track_studded_rest: take("brr_layout_track_studded_rest", 3),
    brr_layout_track_kit_new: take("brr_layout_track_kit_new", 2),
    brr_layout_track_kit_drop: take("brr_layout_track_kit_drop", 1),
    brr_layout_track_end_miss: take("brr_layout_track_end_miss", 4),
    brr_layout_track_fit_miss: take("brr_layout_track_fit_miss", 3),
    brr_layout_track_ladder: take("brr_layout_track_ladder", 2),
    brr_layout_track_snap_over: take("brr_layout_track_snap_over", 7),
    brr_layout_closure_begin: take("brr_layout_closure_begin", 8),
    brr_layout_closure_advance: take("brr_layout_closure_advance", 2),
    brr_layout_closure_answer: take("brr_layout_closure_answer", 2),
    brr_layout_closure_drop: take("brr_layout_closure_drop", 1),
    brr_layout_out_floats: take("brr_layout_out_floats", 0),
    brr_layout_guideway_new: take("brr_layout_guideway_new", 2),
    brr_layout_guideway_refused: take("brr_layout_guideway_refused", 1),
    brr_layout_guideway_drop: take("brr_layout_guideway_drop", 1),
    brr_layout_envelope_new: take("brr_layout_envelope_new", 2),
    brr_layout_envelope_size: take("brr_layout_envelope_size", 1),
    brr_layout_envelope_check: take("brr_layout_envelope_check", 4),
    brr_layout_envelope_resume: take("brr_layout_envelope_resume", 2),
    brr_layout_envelope_outline: take("brr_layout_envelope_outline", 3),
    brr_layout_envelope_drop: take("brr_layout_envelope_drop", 1),
    brr_layout_volumes_new: take("brr_layout_volumes_new", 0),
    brr_layout_volumes_drop: take("brr_layout_volumes_drop", 1),
    brr_layout_volumes_load: take("brr_layout_volumes_load", 8),
    brr_layout_volumes_unload: take("brr_layout_volumes_unload", 3),
    brr_layout_volumes_body: take("brr_layout_volumes_body", 6),
    brr_layout_volumes_body_unload: take("brr_layout_volumes_body_unload", 3),
    brr_layout_volumes_item: take("brr_layout_volumes_item", 3),
    brr_layout_volumes_add: take("brr_layout_volumes_add", 9),
    brr_layout_volumes_remove: take("brr_layout_volumes_remove", 2),
    brr_layout_volumes_clear: take("brr_layout_volumes_clear", 1),
    brr_layout_volumes_withhold: take("brr_layout_volumes_withhold", 2),
    brr_layout_volumes_resting_on: take("brr_layout_volumes_resting_on", 8),
    brr_layout_volumes_standing_cell: take("brr_layout_volumes_standing_cell", 10),
    brr_layout_solver_new: take("brr_layout_solver_new", 1),
    brr_layout_solver_reach: take("brr_layout_solver_reach", 1),
    brr_layout_solver_load: take("brr_layout_solver_load", 6),
    brr_layout_solver_unload: take("brr_layout_solver_unload", 3),
    brr_layout_solver_pin: take("brr_layout_solver_pin", 2),
    brr_layout_solver_insert: take("brr_layout_solver_insert", 8),
    brr_layout_solver_remove: take("brr_layout_solver_remove", 8),
    brr_layout_solver_clear: take("brr_layout_solver_clear", 1),
    brr_layout_solver_withdraw: take("brr_layout_solver_withdraw", 2),
    brr_layout_solver_withdrawn: take("brr_layout_solver_withdrawn", 1),
    brr_layout_solver_restore: take("brr_layout_solver_restore", 1),
    brr_layout_solver_revision: take("brr_layout_solver_revision", 1),
    brr_layout_solver_votes: take("brr_layout_solver_votes", 8),
    brr_layout_solver_mates: take("brr_layout_solver_mates", 9),
    brr_layout_solver_joins: take("brr_layout_solver_joins", 10),
    brr_layout_solver_seam: take("brr_layout_solver_seam", 10),
    brr_layout_solver_propose: take("brr_layout_solver_propose", 10),
    brr_layout_solver_rank: take("brr_layout_solver_rank", 11),
    brr_layout_solver_propose_from: take("brr_layout_solver_propose_from", 11),
    brr_layout_rest_new: take("brr_layout_rest_new", 0),
    brr_layout_rest_drop: take("brr_layout_rest_drop", 1),
    brr_layout_rest_load: take("brr_layout_rest_load", 5),
    brr_layout_rest_unload: take("brr_layout_rest_unload", 3),
    brr_layout_rest_insert: take("brr_layout_rest_insert", 8),
    brr_layout_rest_remove: take("brr_layout_rest_remove", 2),
    brr_layout_rest_clear: take("brr_layout_rest_clear", 1),
    brr_layout_rest_query: take("brr_layout_rest_query", 8),
    brr_layout_rest_levels: take("brr_layout_rest_levels", 10),
    brr_layout_support_set: take("brr_layout_support_set", 3),
    brr_layout_support_remove: take("brr_layout_support_remove", 1),
    brr_layout_support_clear: take("brr_layout_support_clear", 0),
    brr_layout_support_holdees: take("brr_layout_support_holdees", 1),
    brr_layout_support_settle: take("brr_layout_support_settle", 0),
    brr_layout_support_riders: take("brr_layout_support_riders", 4),
    brr_layout_network_clear: take("brr_layout_network_clear", 0),
    brr_layout_network_insert: take("brr_layout_network_insert", 6),
    brr_layout_network_remove: take("brr_layout_network_remove", 2),
    brr_layout_network_remove_owner: take("brr_layout_network_remove_owner", 1),
    brr_layout_network_hold: take("brr_layout_network_hold", 1),
    brr_layout_network_propose: take("brr_layout_network_propose", 8),
    brr_layout_network_count: take("brr_layout_network_count", 6),
    brr_layout_network_mates: take("brr_layout_network_mates", 6),
    brr_layout_network_joins_part: take("brr_layout_network_joins_part", 9),
    brr_layout_network_open_ends: take("brr_layout_network_open_ends", 0),
    brr_layout_network_partner: take("brr_layout_network_partner", 3),
    brr_layout_network_point: take("brr_layout_network_point", 3),
    brr_layout_network_joins: take("brr_layout_network_joins", 0),
    brr_layout_network_members: take("brr_layout_network_members", 0),
    brr_layout_network_among: take("brr_layout_network_among", 1),
    brr_layout_kind: take("brr_layout_kind", 1),
    brr_layout_lattice: take("brr_layout_lattice", 1),
    brr_layout_place: take("brr_layout_place", 2),
    brr_layout_unplace: take("brr_layout_unplace", 1),
    brr_layout_clear: take("brr_layout_clear", 0),
    brr_layout_hold: take("brr_layout_hold", 2),
    brr_layout_release: take("brr_layout_release", 0),
    brr_layout_snap: take("brr_layout_snap", 10),
    brr_layout_snap_joins: take("brr_layout_snap_joins", 4),
    brr_layout_candidates: take("brr_layout_candidates", 0),
    brr_layout_solids_reset: take("brr_layout_solids_reset", 1),
    brr_layout_part_solid: take("brr_layout_part_solid", 4),
    brr_layout_solids_cross: take("brr_layout_solids_cross", 2),
    brr_layout_roads_new: take("brr_layout_roads_new", 0),
    brr_layout_roads_drop: take("brr_layout_roads_drop", 1),
    brr_layout_roads_surface: take("brr_layout_roads_surface", 6),
    brr_layout_roads_parts: take("brr_layout_roads_parts", 2),
    brr_layout_roads_surface_unload: take("brr_layout_roads_surface_unload", 2),
    brr_layout_roads_street_sides: take("brr_layout_roads_street_sides", 2),
    brr_layout_roads_body: take("brr_layout_roads_body", 5),
    brr_layout_roads_body_unload: take("brr_layout_roads_body_unload", 3),
    brr_layout_roads_cells: take("brr_layout_roads_cells", 4),
    brr_layout_roads_cells_unload: take("brr_layout_roads_cells_unload", 3),
    brr_layout_roads_place: take("brr_layout_roads_place", 8),
    brr_layout_roads_unplace: take("brr_layout_roads_unplace", 2),
    brr_layout_roads_unplace_all: take("brr_layout_roads_unplace_all", 1),
    brr_layout_roads_add: take("brr_layout_roads_add", 8),
    brr_layout_roads_remove: take("brr_layout_roads_remove", 2),
    brr_layout_roads_clear: take("brr_layout_roads_clear", 1),
    brr_layout_roads_touch: take("brr_layout_roads_touch", 5),
    brr_layout_roads_report: take("brr_layout_roads_report", 1),
    brr_layout_roads_view: take("brr_layout_roads_view", 3),
    brr_layout_roads_view_drop: take("brr_layout_roads_view_drop", 2),
    brr_layout_roads_fit: take("brr_layout_roads_fit", 8),
    brr_layout_roads_clean: take("brr_layout_roads_clean", 9),
    brr_layout_roads_overlap: take("brr_layout_roads_overlap", 9),
    brr_layout_roads_describe: take("brr_layout_roads_describe", 9),
    brr_layout_roads_snaps: take("brr_layout_roads_snaps", 11),
    brr_layout_roads_resting: take("brr_layout_roads_resting", 4),
    brr_layout_roads_lift: take("brr_layout_roads_lift", 8),
    brr_layout_roads_refill: take("brr_layout_roads_refill", 9),
    brr_layout_check: take("brr_layout_check", 2),
    brr_layout_search_new: take("brr_layout_search_new", 0),
    brr_layout_search_drop: take("brr_layout_search_drop", 1),
    brr_layout_search_aim: take("brr_layout_search_aim", 2),
    brr_layout_search_advance: take("brr_layout_search_advance", 2),
  } as const;
}
