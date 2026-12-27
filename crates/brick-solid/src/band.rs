use std::cmp::Ordering;

use num_bigint::BigInt;

use brick_math::exact::ExactRational;

const IDENTIFY_SIXTEENTHS_NUMERATOR: u32 = 1;
const IDENTIFY_SIXTEENTHS_DENOMINATOR: u32 = 125;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BandStep {
    value: ExactRational,
    root: bool,
}

impl BandStep {
    pub fn exact(steps: ExactRational) -> BandStep {
        BandStep {
            value: steps,
            root: false,
        }
    }

    pub fn root(square: ExactRational) -> BandStep {
        match BandStep::rational_root(&square) {
            Some(radius) => BandStep::exact(radius),
            None => BandStep {
                value: square,
                root: true,
            },
        }
    }

    pub fn identified(self) -> BandStep {
        let nearest = self.to_f64().round();
        let Ok(grid) = i32::try_from(nearest as i64) else {
            return self;
        };
        let limit = ExactRational::new(
            BigInt::from(IDENTIFY_SIXTEENTHS_NUMERATOR),
            BigInt::from(IDENTIFY_SIXTEENTHS_DENOMINATOR),
        )
        .expect("a positive denominator");
        let centre = ExactRational::integer(i64::from(grid));
        let low = centre.sub(&limit);
        let high = centre.add(&limit);
        let within = if self.root {
            low.sign() != Ordering::Less
                && self.value.compare(&low.mul(&low)) != Ordering::Less
                && self.value.compare(&high.mul(&high)) != Ordering::Greater
        } else {
            self.value.compare(&low) != Ordering::Less
                && self.value.compare(&high) != Ordering::Greater
        };
        if within {
            BandStep::from(grid)
        } else {
            self
        }
    }

    pub fn rational(&self) -> &ExactRational {
        &self.value
    }

    pub fn is_root(&self) -> bool {
        self.root
    }

    pub fn grid(&self) -> Option<i32> {
        (!self.root && self.value.denominator() == &BigInt::from(1u32))
            .then(|| i32::try_from(self.value.numerator()).ok())
            .flatten()
    }

    pub fn is_zero(&self) -> bool {
        self.value.sign() == Ordering::Equal
    }

    pub fn add(&self, other: &BandStep) -> BandStep {
        BandStep::exact(self.value.add(&other.value))
    }

    pub fn sub(&self, other: &BandStep) -> BandStep {
        self.add(&other.neg())
    }

    pub fn mul(&self, other: &BandStep) -> BandStep {
        match (self.root, other.root) {
            (false, false) => BandStep::exact(self.value.mul(&other.value)),
            (true, true) => BandStep::root(self.value.mul(&other.value)),
            (true, false) => {
                let scaled = BandStep::root(self.value.mul(&other.value.mul(&other.value)));
                if other.value.sign() == Ordering::Less {
                    scaled.neg()
                } else {
                    scaled
                }
            }
            (false, true) => other.mul(self),
        }
    }

    pub fn div(&self, other: &BandStep) -> Option<BandStep> {
        if other.is_zero() {
            return None;
        }
        match (self.root, other.root) {
            (false, false) => self.value.div(&other.value).map(BandStep::exact),
            (true, true) => self.value.div(&other.value).map(BandStep::root),
            (true, false) => {
                let scaled = BandStep::root(self.value.div(&other.value.mul(&other.value))?);
                Some(if other.value.sign() == Ordering::Less {
                    scaled.neg()
                } else {
                    scaled
                })
            }
            (false, true) => {
                let scaled = BandStep::root(self.value.mul(&self.value).div(&other.value)?);
                Some(if self.value.sign() == Ordering::Less {
                    scaled.neg()
                } else {
                    scaled
                })
            }
        }
    }

    pub fn neg(&self) -> BandStep {
        BandStep {
            value: self.value.neg(),
            root: self.root,
        }
    }

    pub fn to_f64(&self) -> f64 {
        let value = self.value.to_f64();
        if self.root {
            value.signum() * value.abs().sqrt()
        } else {
            value
        }
    }

    pub fn rational_root(square: &ExactRational) -> Option<ExactRational> {
        if square.sign() == Ordering::Less {
            return None;
        }
        let root = |value: &BigInt| {
            let found = value.sqrt();
            (&found * &found == *value).then_some(found)
        };
        ExactRational::new(root(square.numerator())?, root(square.denominator())?)
    }

    fn signed_square(&self) -> ExactRational {
        let square = self.value.mul(&self.value);
        if self.value.sign() == Ordering::Less {
            square.neg()
        } else {
            square
        }
    }
}

impl From<i32> for BandStep {
    fn from(steps: i32) -> BandStep {
        BandStep::exact(ExactRational::integer(i64::from(steps)))
    }
}

impl From<i64> for BandStep {
    fn from(steps: i64) -> BandStep {
        BandStep::exact(ExactRational::integer(steps))
    }
}

impl Ord for BandStep {
    fn cmp(&self, other: &BandStep) -> Ordering {
        match (self.root, other.root) {
            (false, false) | (true, true) => self.value.compare(&other.value),
            (true, false) => self.value.compare(&other.signed_square()),
            (false, true) => self.signed_square().compare(&other.value),
        }
    }
}

impl PartialOrd for BandStep {
    fn partial_cmp(&self, other: &BandStep) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl PartialEq<i32> for BandStep {
    fn eq(&self, other: &i32) -> bool {
        self.grid() == Some(*other)
    }
}

impl PartialOrd<i32> for BandStep {
    fn partial_cmp(&self, other: &i32) -> Option<Ordering> {
        Some(self.cmp(&BandStep::from(*other)))
    }
}

pub fn steeper(
    first: [&BandStep; 2],
    first_width: &BandStep,
    second: [&BandStep; 2],
    second_width: &BandStep,
) -> bool {
    let change = |[from, to]: [&BandStep; 2]| {
        let change = RadicalSum::of(to).sub(&RadicalSum::of(from));
        if change.sign() == Ordering::Less {
            change.neg()
        } else {
            change
        }
    };
    change(first)
        .scale(second_width.rational())
        .compare(&change(second).scale(first_width.rational()))
        == Ordering::Greater
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RadicalSum {
    terms: Vec<(ExactRational, ExactRational)>,
}

const TRIAL_LIMIT: u32 = 1 << 12;
const FIRST_BRACKET_BITS: u32 = 64;

fn root_bracket(radicand: &ExactRational, bits: u32) -> (ExactRational, ExactRational) {
    let scaled = (radicand.numerator() * radicand.denominator()) << (2 * bits as usize);
    let root = scaled.sqrt();
    let denominator = radicand.denominator() << bits as usize;
    let exact = &root * &root == scaled;
    let below =
        ExactRational::new(root.clone(), denominator.clone()).expect("a positive denominator");
    let above = if exact {
        below.clone()
    } else {
        ExactRational::new(root + 1u32, denominator).expect("a positive denominator")
    };
    (below, above)
}

fn square_free(radicand: &ExactRational) -> (ExactRational, ExactRational) {
    let whole = radicand.numerator() * radicand.denominator();
    let mut outside = BigInt::from(1u32);
    let mut inside = whole;
    let root = inside.sqrt();
    if &root * &root == inside {
        outside = root;
        inside = BigInt::from(1u32);
    }
    let mut factor = BigInt::from(2u32);
    while factor <= BigInt::from(TRIAL_LIMIT) && &factor * &factor <= inside {
        let square = &factor * &factor;
        while (&inside % &square) == BigInt::from(0u32) {
            inside /= &square;
            outside *= &factor;
        }
        factor += 1u32;
    }
    let coefficient = ExactRational::new(outside, radicand.denominator().clone())
        .expect("a positive denominator");
    (
        coefficient,
        ExactRational::new(inside, BigInt::from(1u32)).expect("one is not zero"),
    )
}

impl RadicalSum {
    pub fn of(step: &BandStep) -> RadicalSum {
        if step.is_zero() {
            return RadicalSum { terms: Vec::new() };
        }
        if !step.is_root() {
            return RadicalSum {
                terms: vec![(step.rational().clone(), ExactRational::integer(1))],
            };
        }
        let negative = step.rational().sign() == Ordering::Less;
        let magnitude = if negative {
            step.rational().neg()
        } else {
            step.rational().clone()
        };
        let (coefficient, radicand) = square_free(&magnitude);
        RadicalSum {
            terms: vec![(
                if negative {
                    coefficient.neg()
                } else {
                    coefficient
                },
                radicand,
            )],
        }
    }

    fn insert(&mut self, coefficient: ExactRational, radicand: ExactRational) {
        if coefficient.sign() == Ordering::Equal {
            return;
        }
        let found = self.terms.iter_mut().find_map(|(c, r)| {
            let ratio = radicand.div(r)?;
            BandStep::rational_root(&ratio).map(|scale| (c, scale))
        });
        match found {
            Some((c, scale)) => *c = c.add(&coefficient.mul(&scale)),
            None => self.terms.push((coefficient, radicand)),
        }
        self.terms.retain(|(c, _)| c.sign() != Ordering::Equal);
    }

    pub fn add(&self, other: &RadicalSum) -> RadicalSum {
        let mut out = self.clone();
        for (c, r) in &other.terms {
            out.insert(c.clone(), r.clone());
        }
        out
    }

    pub fn neg(&self) -> RadicalSum {
        RadicalSum {
            terms: self
                .terms
                .iter()
                .map(|(c, r)| (c.neg(), r.clone()))
                .collect(),
        }
    }

    pub fn sub(&self, other: &RadicalSum) -> RadicalSum {
        self.add(&other.neg())
    }

    pub fn mul(&self, other: &RadicalSum) -> RadicalSum {
        let mut out = RadicalSum { terms: Vec::new() };
        for (c1, r1) in &self.terms {
            for (c2, r2) in &other.terms {
                let (factor, radicand) = square_free(&r1.mul(r2));
                out.insert(c1.mul(c2).mul(&factor), radicand);
            }
        }
        out
    }

    pub fn scale(&self, factor: &ExactRational) -> RadicalSum {
        RadicalSum {
            terms: self
                .terms
                .iter()
                .map(|(c, r)| (c.mul(factor), r.clone()))
                .collect(),
        }
    }

    pub fn sign(&self) -> Ordering {
        if self.terms.is_empty() {
            return Ordering::Equal;
        }
        let mut bits = FIRST_BRACKET_BITS;
        loop {
            let (low, high) = self.bracket(bits);
            if low.sign() == Ordering::Greater {
                return Ordering::Greater;
            }
            if high.sign() == Ordering::Less {
                return Ordering::Less;
            }
            bits *= 2;
        }
    }

    fn bracket(&self, bits: u32) -> (ExactRational, ExactRational) {
        let mut low = ExactRational::integer(0);
        let mut high = ExactRational::integer(0);
        for (coefficient, radicand) in &self.terms {
            let (below, above) = root_bracket(radicand, bits);
            let (least, most) = if coefficient.sign() == Ordering::Less {
                (coefficient.mul(&above), coefficient.mul(&below))
            } else {
                (coefficient.mul(&below), coefficient.mul(&above))
            };
            low = low.add(&least);
            high = high.add(&most);
        }
        (low, high)
    }

    pub fn compare(&self, other: &RadicalSum) -> Ordering {
        self.sub(other).sign()
    }

    pub fn to_f64(&self) -> f64 {
        self.terms
            .iter()
            .map(|(c, r)| c.to_f64() * r.to_f64().sqrt())
            .sum()
    }

    pub fn inverse(&self) -> Option<RadicalSum> {
        if self.terms.is_empty() {
            return None;
        }
        let mut numerator = RadicalSum {
            terms: vec![(ExactRational::integer(1), ExactRational::integer(1))],
        };
        let mut denominator = self.clone();
        while denominator.rational().is_none() {
            let (c, r) = denominator.terms[0].clone();
            let conjugate = RadicalSum {
                terms: vec![(c, r)],
            }
            .sub(&RadicalSum {
                terms: denominator.terms[1..].to_vec(),
            });
            numerator = numerator.mul(&conjugate);
            denominator = denominator.mul(&conjugate);
        }
        let rational = denominator.rational()?;
        Some(numerator.scale(&ExactRational::integer(1).div(&rational)?))
    }

    pub fn terms(&self) -> &[(ExactRational, ExactRational)] {
        &self.terms
    }

    pub fn rational(&self) -> Option<ExactRational> {
        match self.terms.as_slice() {
            [] => Some(ExactRational::integer(0)),
            [(c, r)] if *r == ExactRational::integer(1) => Some(c.clone()),
            _ => None,
        }
    }
}
