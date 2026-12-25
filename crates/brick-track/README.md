# brick-track

Track as a brick engine plugin, and the track closure search the layout module runs. Each plugin role sits behind its own cargo feature, so a binary links only the roles it runs; the closure search is always built.

- **`layout`** (query time, default): `TrackLayout`, a `brick_layout::LayoutPlugin` under the id `track`. It registers:
  - the **track end** connector kind (`track.end`) and its mating rule: two ends mate when their frames coincide exactly in ℤ[ζ₁₆] and at one height, facing each other (their headings differ by half a turn);
  - the **track pose lattice** (`track`): any of the 16 headings, any ℤ[ζ₁₆] translation in whole studs, at whole plates. That's what lets a held switch turn to a curve's 22.5° end.
- **Track closure search** (always built): `ClearClosure`, `Clearance` and `KitFrames`, which search, within a work budget, for a run of the kit's track that closes two ends clear of what's placed. Given no fewer-pieces bound (`fewest_pieces` is infinite), it only checks the candidate runs it's given, cheapest first, and never searches past them: a drawn stroke's short joins ask for that. The layout module's `brr_layout_clearance_*`, `brr_layout_track_kit_*` and `brr_layout_closure_*` exports drive it.
- **Held body** (always built): `Body`, the outlines of the pieces a held arrangement is made of, which says whether a point is over them. The layout module's `brr_layout_track_snap_over` hands it to `Layout::snap_over`, so pointing anywhere over where a piece would lie finds that exact pose.

The engine's `Layout::snap` does the search and the solve; this crate only says which frames mate and which poses track can take. It never sees a part number, a catalog entry or a set. `lug-engine` registers it behind its default-on `track` feature, and `cargo check -p lug-engine --no-default-features` builds the engine without it.
