#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BranchAim {
    OpenGround,
    LaidTrack,
    OpenEnd,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BranchEnd {
    Keep,
    Drop,
}

pub fn branch_end(branched: bool, aim: BranchAim, finished: bool) -> BranchEnd {
    if !branched || finished {
        return BranchEnd::Keep;
    }
    match aim {
        BranchAim::OpenGround => BranchEnd::Keep,
        BranchAim::LaidTrack | BranchAim::OpenEnd => BranchEnd::Drop,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_unfinished_branch_aimed_at_track_is_dropped() {
        assert_eq!(
            branch_end(true, BranchAim::LaidTrack, false),
            BranchEnd::Drop
        );
        assert_eq!(branch_end(true, BranchAim::OpenEnd, false), BranchEnd::Drop);
        assert_eq!(
            branch_end(true, BranchAim::OpenGround, false),
            BranchEnd::Keep
        );
        assert_eq!(
            branch_end(true, BranchAim::LaidTrack, true),
            BranchEnd::Keep
        );
        assert_eq!(
            branch_end(false, BranchAim::LaidTrack, false),
            BranchEnd::Keep
        );
        assert_eq!(
            branch_end(false, BranchAim::OpenEnd, false),
            BranchEnd::Keep
        );
    }
}
