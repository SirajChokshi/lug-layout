use super::{Body, BodyError, BodyWorld, HeldBody};
use crate::volume::{Ignore, OverlapHit};

impl BodyWorld {
    pub fn zones_hang_on_order(&self) -> bool {
        self.zones.hang_on_order()
    }

    pub fn blockers(
        &mut self,
        held: HeldBody,
        moving: Option<i32>,
        found: &mut Vec<OverlapHit>,
    ) -> Result<(), BodyError> {
        found.clear();
        let body = self.body(held.body)?;
        self.pose_held(body.volumes, held.pose)?;
        self.pose_studs(held.body, held.pose)?;
        self.exemptions.moving = moving;
        self.exemptions.deferred.clear();
        let passed = self.pass_blockers(&body, held, moving, found);
        for hit in found.iter() {
            self.exemptions.withheld.remove(&hit.owner);
        }
        passed
    }

    fn pass_blockers(
        &mut self,
        body: &Body,
        held: HeldBody,
        moving: Option<i32>,
        found: &mut Vec<OverlapHit>,
    ) -> Result<(), BodyError> {
        if !self.pass_zoned(body, held, moving, found)? {
            self.pass_unzoned(body, held, moving, found)?;
        }
        let mut hit = OverlapHit::default();
        for stud_cell in 0..self.studs.count() {
            while self.held_stud_pushes_in(body, held.pose, stud_cell, &mut hit) {
                self.pass(hit, found);
            }
        }
        if self.reaching == 0 {
            return Ok(());
        }
        for held_cell in 0..self.held.count() {
            while self.placed_stud_pushes_in(body, held.pose, held_cell, &mut hit) {
                self.pass(hit, found);
            }
        }
        Ok(())
    }

    fn pass(&mut self, hit: OverlapHit, found: &mut Vec<OverlapHit>) {
        self.exemptions.withheld.insert(hit.owner);
        found.push(hit);
    }

    fn pass_zoned(
        &mut self,
        body: &Body,
        held: HeldBody,
        moving: Option<i32>,
        found: &mut Vec<OverlapHit>,
    ) -> Result<bool, BodyError> {
        let mut hit = OverlapHit::default();
        let Some(mut standing) = self.zones.next_standing(0, &self.exemptions.withheld) else {
            return Ok(false);
        };
        for held_cell in 0..self.held.count() {
            while self.volumes.index.overlaps_at(
                &self.held,
                held_cell,
                &mut Ignore::Exempt(&mut self.exemptions),
                &mut hit,
            ) {
                self.name_blocker(held, held_cell, true, moving, &mut hit)?;
                self.pass(hit, found);
                let withheld = &self.exemptions.withheld;
                let Some(next) = self.zones.next_standing(standing, withheld) else {
                    return Ok(false);
                };
                standing = next;
            }
        }
        for k in 0..self.exemptions.deferred.len() {
            while let Some(held_cell) = self.deferred_blocks(body, held.pose, k, &mut hit)? {
                self.name_blocker(held, held_cell as usize, true, moving, &mut hit)?;
                self.pass(hit, found);
            }
        }
        Ok(true)
    }

    fn pass_unzoned(
        &mut self,
        body: &Body,
        held: HeldBody,
        moving: Option<i32>,
        found: &mut Vec<OverlapHit>,
    ) -> Result<(), BodyError> {
        let mut hit = OverlapHit::default();
        let Some(grid) = self.grid_of(body.volumes) else {
            return Ok(());
        };
        for held_cell in grid.cells.iter().copied().flatten() {
            while self.volumes.index.overlaps_at(
                &self.held,
                held_cell,
                &mut Ignore::Bystanders(&self.exemptions),
                &mut hit,
            ) {
                self.name_blocker(held, held_cell, false, moving, &mut hit)?;
                self.pass(hit, found);
            }
        }
        Ok(())
    }
}
