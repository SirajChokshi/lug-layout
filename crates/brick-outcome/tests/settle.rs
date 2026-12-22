use brick_outcome::{
    Change, Code, IfNothing, Outcome, OutcomeError, Reason, Status, Subject, CORE,
};

const ALREADY_THERE: Code = Code::new(CORE, "already-there");

fn added() -> Change {
    Change::Added {
        subject: Subject::placement(1),
    }
}

fn skipped() -> Change {
    Change::skipped(None, 3, 0)
}

fn reason() -> Vec<Reason> {
    vec![Reason::new(ALREADY_THERE)]
}

#[test]
fn settle_reads_the_status_from_the_changes() {
    let cases = [
        (vec![added()], vec![], IfNothing::Refused, Status::Applied),
        (
            vec![added(), skipped()],
            reason(),
            IfNothing::Refused,
            Status::PartlyApplied,
        ),
        (
            vec![skipped()],
            reason(),
            IfNothing::Refused,
            Status::Refused,
        ),
        (
            vec![skipped()],
            reason(),
            IfNothing::Unchanged,
            Status::NoChange,
        ),
        (vec![], reason(), IfNothing::Unchanged, Status::NoChange),
    ];
    for (changes, reasons, if_nothing, status) in cases {
        let settled = Outcome::settle(changes, reasons, if_nothing).expect("a settled outcome");
        assert_eq!(settled.status(), status);
    }
}

#[test]
fn an_empty_delta_still_needs_a_reason() {
    assert_eq!(
        Outcome::settle(vec![], vec![], IfNothing::Refused),
        Err(OutcomeError::Unexplained(Status::Refused))
    );
}
