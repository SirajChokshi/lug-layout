use super::document::{BlueBrickMap, Color, Layer, MapProperties, ReadIssue};
use super::element::Element;
use super::format::{Format, NEWEST_FORMAT};
use super::layers::{
    area_layer, brick_layer, grid_layer, ruler_layer, text_layer, LayerContext, LayerRead,
};
use super::node::{FromNode, Node};
use super::references::ReferenceResolver;
use super::BlueBrickError;

const MAP_ELEMENT: &str = "Map";
const EVENT_ELEMENTS: [&str; 2] = ["Event", "Show"];
const OPAQUE_PERCENT: i32 = 100;

pub fn read_bbm(bytes: &[u8]) -> Result<BlueBrickMap, BlueBrickError> {
    let root = Element::parse(bytes).map_err(BlueBrickError::NotXml)?;
    if root.name() != MAP_ELEMENT {
        return Err(BlueBrickError::NotMap(format!(
            "its root element is <{}>, not <{MAP_ELEMENT}>",
            root.name()
        )));
    }
    let map = Node::root(&root);
    let version = map
        .child("Version")
        .ok_or_else(|| BlueBrickError::NotMap("its <Map> has no <Version>".to_string()))?;
    let version = u32::try_from(version.as_integer()?)
        .map_err(|_| version.malformed(format!("{:?} isn't a version", version.text())))?;
    if version > NEWEST_FORMAT {
        return Err(BlueBrickError::NewerVersion { version });
    }
    let format = Format::new(version);
    let properties = read_properties(&map, format)?;
    let mut layers = Vec::new();
    let mut references = Vec::new();
    let mut issues = Vec::new();
    for (position, layer) in map.required("Layers")?.each("Layer").enumerate() {
        let layer_type = layer
            .attribute("type")
            .ok_or_else(|| layer.malformed("has no type attribute"))?;
        let read_layer: fn(&Node<'_>, LayerContext) -> Result<LayerRead, BlueBrickError> =
            match layer_type {
                "grid" => grid_layer,
                "brick" => brick_layer,
                "area" => area_layer,
                "text" => text_layer,
                "ruler" => ruler_layer,
                _ => {
                    issues.push(ReadIssue::SkippedLayer {
                        position,
                        layer_type: layer_type.to_string(),
                    });
                    continue;
                }
            };
        let id = if format.has_layer_ids() {
            Some(layer.id_attribute()?)
        } else {
            None
        };
        let name = layer.string("Name")?;
        let visible = layer.boolean("Visible")?;
        let opacity = read_opacity(&layer, format)?;
        let hull = if format.has_hulls() {
            Some(layer.read("HullProperties", format)?)
        } else {
            None
        };
        let context = LayerContext {
            index: layers.len(),
            format,
        };
        let read = read_layer(&layer, context)?;
        layers.push(Layer {
            id,
            name,
            visible,
            opacity,
            hull,
            content: read.content,
        });
        references.extend(read.references);
        issues.extend(read.issues);
    }
    let resolver = ReferenceResolver::new(&layers, &references);
    issues.extend(resolver.resolve(&mut layers, &references));
    Ok(BlueBrickMap {
        version,
        properties,
        layers,
        issues,
    })
}

fn read_properties(map: &Node<'_>, format: Format) -> Result<MapProperties, BlueBrickError> {
    Ok(MapProperties {
        author: map.string("Author")?,
        lug: map.string("LUG")?,
        event: map.required_any(&EVENT_ELEMENTS)?.text().to_string(),
        date: map.read("Date", format)?,
        comment: if format.has_comment() {
            map.string("Comment")?
        } else {
            String::new()
        },
        background: map
            .child("BackgroundColor")
            .map(|color| Color::from_node(&color, format))
            .transpose()?,
    })
}

fn read_opacity(layer: &Node<'_>, format: Format) -> Result<i32, BlueBrickError> {
    let Some(transparency) = layer.child("Transparency") else {
        return if format.has_layer_opacity() {
            Err(layer.malformed("has no <Transparency>"))
        } else {
            Ok(OPAQUE_PERCENT)
        };
    };
    let percent = transparency.as_integer()?;
    (0..=OPAQUE_PERCENT)
        .contains(&percent)
        .then_some(percent)
        .ok_or_else(|| transparency.malformed(format!("{percent} isn't a percentage")))
}
