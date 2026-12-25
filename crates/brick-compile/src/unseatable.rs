use brick_connect::{FaceSection, Gender};
use brick_ldraw::model::ModelInstance;
use brick_math::affine::Vec3;
const ALIGNED: f64 = 1e-6;

#[derive(Clone, Debug, PartialEq)]
pub struct ConnectorSite {
    pub gender: Gender,
    pub origin: Vec3,
    pub axis: Vec3,
    pub caps: u8,
    pub slide: bool,
    pub group: Option<String>,
    pub sections: Vec<FaceSection>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct UnseatableSite {
    pub male: bool,
    pub origin: Vec3,
    pub axis: Vec3,
    pub caps: u8,
    pub slide: bool,
    pub group: Option<String>,
    pub sections: Vec<FaceSection>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Unseatable {
    pub sites: Vec<UnseatableSite>,
}

fn on_axis(direction: Vec3) -> bool {
    let unit = direction
        .iter()
        .filter(|c| (c.abs() - 1.0).abs() <= ALIGNED)
        .count();
    let flat = direction.iter().filter(|c| c.abs() <= ALIGNED).count();
    unit == 1 && flat == 2
}

fn linear(m: &[f64; 12], v: Vec3) -> Vec3 {
    [
        m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
        m[4] * v[0] + m[5] * v[1] + m[6] * v[2],
        m[8] * v[0] + m[9] * v[1] + m[10] * v[2],
    ]
}

pub fn unseatable(instances: &[ModelInstance], connectors: &[&[ConnectorSite]]) -> Unseatable {
    let mut found = Unseatable::default();
    for (instance, sites) in instances.iter().zip(connectors) {
        for site in *sites {
            let axis = linear(&instance.matrix.m, site.axis);
            let norm = (axis[0] * axis[0] + axis[1] * axis[1] + axis[2] * axis[2]).sqrt();
            if norm == 0.0 {
                continue;
            }
            let axis = axis.map(|c| c / norm);
            if on_axis(axis) {
                continue;
            }
            found.sites.push(UnseatableSite {
                male: site.gender == Gender::Male,
                origin: instance.matrix.apply(site.origin),
                axis,
                caps: site.caps,
                slide: site.slide,
                group: site.group.clone(),
                sections: site.sections.clone(),
            });
        }
    }
    found
}

pub fn sites_of(faces: &[brick_connect::MatingFace]) -> Vec<ConnectorSite> {
    faces
        .iter()
        .map(|face| ConnectorSite {
            gender: face.gender,
            origin: face.origin,
            axis: face.axis,
            caps: face.caps,
            slide: face.slide,
            group: face.group.clone().filter(|token| !token.is_empty()),
            sections: face.sections.clone(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use brick_connect::ROUND;
    use brick_math::affine::Affine;

    const TILT: Vec3 = [0.258_819_045_102_520_74, 0.965_925_826_289_068_3, 0.0];

    fn site(axis: Vec3) -> ConnectorSite {
        ConnectorSite {
            gender: Gender::Male,
            origin: [0.0, 4.0, 0.0],
            axis,
            caps: 1,
            slide: true,
            group: Some("peg".into()),
            sections: vec![FaceSection {
                code: ROUND,
                size: 2.0,
                length: 6.0,
            }],
        }
    }

    fn instance(matrix: Affine) -> ModelInstance {
        ModelInstance {
            part: "part.dat".into(),
            inline: None,
            color: 0,
            matrix,
            submodel: None,
        }
    }

    #[test]
    fn connectors_along_the_model_axes_leave_no_tilted_sites() {
        let sites = [
            site([0.0, 1.0, 0.0]),
            site([0.0, -1.0, 0.0]),
            site([1.0, 0.0, 0.0]),
            site([0.0, 0.0, 1.0]),
        ];
        let found = unseatable(&[instance(Affine::IDENTITY)], &[&sites]);
        assert!(found.sites.is_empty());
    }

    #[test]
    fn a_tilted_connector_is_kept_where_its_part_puts_it_with_its_shape() {
        let moved = Affine {
            m: [
                1.0, 0.0, 0.0, 20.0, 0.0, 1.0, 0.0, 8.0, 0.0, 0.0, 1.0, -10.0,
            ],
        };
        let sites = [site([0.0, 1.0, 0.0]), site(TILT)];
        let found = unseatable(&[instance(moved)], &[&sites]);
        assert_eq!(
            found.sites,
            vec![UnseatableSite {
                male: true,
                origin: [20.0, 12.0, -10.0],
                axis: TILT,
                caps: 1,
                slide: true,
                group: Some("peg".into()),
                sections: sites[1].sections.clone(),
            }]
        );
    }

    #[test]
    fn an_upright_connector_on_a_tilted_part_becomes_a_tilted_site() {
        let (c, s) = (TILT[1], TILT[0]);
        let leaning = Affine {
            m: [c, s, 0.0, 0.0, -s, c, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0],
        };
        let sites = [site([0.0, 1.0, 0.0])];
        let found = unseatable(&[instance(leaning)], &[&sites]);
        assert_eq!(found.sites.len(), 1);
        let axis = found.sites[0].axis;
        assert!((axis[0] - s).abs() < 1e-12 && (axis[1] - c).abs() < 1e-12 && axis[2] == 0.0);
    }
}
