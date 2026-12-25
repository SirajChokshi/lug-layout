use brick_math::zeta16::PlaneStuds;

const LAYER_ID: u64 = 9000;
const FIRST_CONNECTION_ID: u64 = 1000;
const BLACK: &str = "<IsKnownColor>true</IsKnownColor><Name>Black</Name>";

type End = (usize, usize);
pub type DrawnLink = (End, End);

pub struct Drawn {
    pub part: &'static str,
    pub centre: PlaneStuds,
    pub size: [f64; 2],
    pub orientation: String,
    pub altitude: &'static str,
}

fn connection_id(brick: usize, end: usize) -> u64 {
    FIRST_CONNECTION_ID + 2 * brick as u64 + end as u64
}

pub fn map_bytes(bricks: &[Drawn], links: &[DrawnLink]) -> Vec<u8> {
    let linked = |brick: usize, end: usize| {
        links.iter().find_map(|&(a, b)| {
            if a == (brick, end) {
                Some(connection_id(b.0, b.1))
            } else if b == (brick, end) {
                Some(connection_id(a.0, a.1))
            } else {
                None
            }
        })
    };
    let xml: String = bricks
        .iter()
        .enumerate()
        .map(|(i, brick)| {
            let ends = links
                .iter()
                .flat_map(|&(a, b)| [a, b])
                .filter(|&(owner, _)| owner == i)
                .map(|(_, end)| end + 1)
                .max()
                .unwrap_or(0);
            let connections: String = (0..ends)
                .map(|end| {
                    let to = linked(i, end).map(|id| id.to_string()).unwrap_or_default();
                    format!(
                        "<Connexion id=\"{}\"><LinkedTo>{to}</LinkedTo></Connexion>",
                        connection_id(i, end)
                    )
                })
                .collect();
            format!(
                "<Brick id=\"{}\"><DisplayArea><X>{:.4}</X><Y>{:.4}</Y><Width>{}</Width><Height>{}</Height></DisplayArea>\
                 <MyGroup /><PartNumber>{}</PartNumber><Orientation>{}</Orientation>\
                 <ActiveConnectionPointIndex>0</ActiveConnectionPointIndex><Altitude>{}</Altitude>\
                 <Connexions count=\"{ends}\">{connections}</Connexions></Brick>",
                i + 1,
                brick.centre.x - brick.size[0] / 2.0,
                brick.centre.z - brick.size[1] / 2.0,
                brick.size[0],
                brick.size[1],
                brick.part,
                brick.orientation,
                brick.altitude,
            )
        })
        .collect();
    format!(
        "<?xml version=\"1.0\"?><Map><Version>9</Version><Author>a</Author><LUG>l</LUG><Event>e</Event>\
         <Date><Day>1</Day><Month>2</Month><Year>2003</Year></Date><Comment>c</Comment><Layers>\
         <Layer type=\"brick\" id=\"{LAYER_ID}\"><Name>b</Name><Visible>true</Visible><Transparency>100</Transparency>\
         <HullProperties isVisible=\"false\"><hullColor>{BLACK}</hullColor><hullThickness>1</hullThickness></HullProperties>\
         <DisplayBrickElevation>false</DisplayBrickElevation><Bricks>{xml}</Bricks><Groups /></Layer></Layers></Map>"
    )
    .into_bytes()
}
