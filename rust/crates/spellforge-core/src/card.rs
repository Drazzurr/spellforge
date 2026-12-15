//! The saved card object, read as-is (docs/engine/CARD-FORMAT.md).
//!
//! A [`Card`] wraps the card's JSON object. Every field, known or not, stays where it was, with
//! its own value: numbers keep their exact text (`serde_json`'s arbitrary precision), keys keep
//! their order. Typed accessors read the documented fields with their defaults; [`normalize`]
//! gives the same view as `normalizeCard` in engine/card-model.js.

use crate::js;
use serde_json::{Map, Value};

pub const CARD_FORMAT: &str = "spellforge-card";
pub const ENVELOPE_VERSION: i64 = 2;
pub const DEFAULT_ENGINE_VERSION: &str = "1.0.0";

/// Defaults of a new card, in Card Conjurer's own order.
pub fn card_defaults() -> Vec<(&'static str, Value)> {
    vec![
        ("width", js::int(2010)),
        ("height", js::int(2814)),
        ("marginX", js::int(0)),
        ("marginY", js::int(0)),
        ("artSource", Value::from("/img/blank.png")),
        ("artX", js::int(0)),
        ("artY", js::int(0)),
        ("artZoom", js::int(1)),
        ("artRotate", js::int(0)),
        ("setSymbolSource", Value::from("/img/blank.png")),
        ("setSymbolX", js::int(0)),
        ("setSymbolY", js::int(0)),
        ("setSymbolZoom", js::int(1)),
        ("watermarkSource", Value::from("/img/blank.png")),
        ("watermarkX", js::int(0)),
        ("watermarkY", js::int(0)),
        ("watermarkZoom", js::int(1)),
        ("watermarkLeft", Value::from("none")),
        ("watermarkRight", Value::from("none")),
        ("watermarkOpacity", js::num(0.4)),
        ("version", Value::from("")),
        // showsFlavorBar has no default: missing means false, as in Card Conjurer.
    ]
}

/// Top-level fields that are numbers; saved cards sometimes hold them as strings (form values).
pub const NUMERIC_FIELDS: &[&str] = &[
    "width",
    "height",
    "marginX",
    "marginY",
    "artX",
    "artY",
    "artZoom",
    "artRotate",
    "setSymbolX",
    "setSymbolY",
    "setSymbolZoom",
    "watermarkX",
    "watermarkY",
    "watermarkZoom",
    "watermarkOpacity",
    "bottomInfoRotate",
    "bottomInfoZoom",
];

/// `toNumber` of card-model.js: a number from a number or a numeric string, else None.
pub fn to_number(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => {
            let f = js::number_value(n);
            if f.is_finite() {
                Some(f)
            } else {
                None
            }
        }
        Value::String(s) if is_number_text(s) => Some(js::string_to_number(s)),
        _ => None,
    }
}

/// `^\s*[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?\s*$` (case-insensitive).
fn is_number_text(s: &str) -> bool {
    let t = js::trim(s);
    // (The regex's \s and JS trim use the same whitespace set.)
    let b = t.as_bytes();
    let mut i = 0;
    if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
        i += 1;
    }
    let d1 = b[i..].iter().take_while(|c| c.is_ascii_digit()).count();
    i += d1;
    if d1 > 0 {
        if i < b.len() && b[i] == b'.' {
            i += 1;
            i += b[i..].iter().take_while(|c| c.is_ascii_digit()).count();
        }
    } else {
        if i >= b.len() || b[i] != b'.' {
            return false;
        }
        i += 1;
        let d2 = b[i..].iter().take_while(|c| c.is_ascii_digit()).count();
        if d2 == 0 {
            return false;
        }
        i += d2;
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        let e = b[i..].iter().take_while(|c| c.is_ascii_digit()).count();
        if e == 0 {
            return false;
        }
        i += e;
    }
    i == b.len()
}

/// `normalizeCard`: defaults for missing fields, numeric strings turned into numbers, the
/// containers (`frames`, `text`, `manaSymbols`, `bottomInfo`) made the right shape. Every other
/// field is kept as it is, in place. An envelope passed by mistake gives its card.
pub fn normalize(card: &Value) -> Value {
    let mut src = card;
    if let Some(m) = js::as_plain(Some(src)) {
        if m.get("format").and_then(Value::as_str) == Some(CARD_FORMAT) && matches!(m.get("card"), Some(Value::Object(_))) {
            src = &m["card"];
        }
    }
    let mut out: Map<String, Value> = match src {
        Value::Object(m) => m.clone(),
        _ => Map::new(),
    };
    let defaults = card_defaults();
    for (k, def) in &defaults {
        let missing = match out.get(*k) {
            None | Some(Value::Null) => true,
            Some(Value::String(s)) if s.is_empty() && def.is_number() => true,
            _ => false,
        };
        if missing {
            out.insert((*k).to_string(), def.clone());
        }
    }
    // Numeric strings like "1e400" become Infinity in JavaScript (written as null); remember them
    // for the size check below, where Infinity counts as a positive size.
    let mut infinite: Vec<(&str, f64)> = Vec::new();
    for k in NUMERIC_FIELDS {
        let Some(v) = out.get(*k) else { continue };
        if let Some(n) = to_number(v) {
            // A numeric string becomes a number; a number keeps its own text.
            if !v.is_number() {
                if n.is_infinite() {
                    infinite.push((k, n));
                }
                out.insert((*k).to_string(), js::num(n));
            }
        } else if let Some((_, def)) = defaults.iter().find(|(d, _)| d == k) {
            if !v.is_number() {
                out.insert((*k).to_string(), def.clone());
            }
        }
    }
    for (k, def) in [("width", 2010), ("height", 2814)] {
        let size = match infinite.iter().find(|(name, _)| *name == k) {
            Some((_, n)) => *n,
            None => out.get(k).map(|v| js::to_number(Some(v))).unwrap_or(f64::NAN),
        };
        // (NaN is not > 0 either.)
        #[allow(clippy::neg_cmp_op_on_partial_ord)]
        if !(size > 0.0) {
            out.insert(k.to_string(), js::int(def));
        }
    }
    if !matches!(out.get("version"), Some(Value::String(_))) {
        let s = match out.get("version") {
            None | Some(Value::Null) => String::new(),
            v => js::to_string(v),
        };
        out.insert("version".into(), Value::String(s));
    }
    if !matches!(out.get("frames"), Some(Value::Array(_))) {
        out.insert("frames".into(), Value::Array(vec![]));
    }
    if !matches!(out.get("text"), Some(Value::Object(_))) {
        out.insert("text".into(), Value::Object(Map::new()));
    }
    if !matches!(out.get("manaSymbols"), Some(Value::Array(_))) {
        out.insert("manaSymbols".into(), Value::Array(vec![]));
    }
    if out.contains_key("bottomInfo") && !matches!(out.get("bottomInfo"), Some(Value::Object(_))) {
        out.insert("bottomInfo".into(), Value::Object(Map::new()));
    }
    Value::Object(out)
}

/// True when a value looks like a card object (not an envelope).
pub fn is_card_like(v: &Value) -> bool {
    let Value::Object(m) = v else { return false };
    if m.get("format").and_then(Value::as_str) == Some(CARD_FORMAT) {
        return false;
    }
    matches!(m.get("frames"), Some(Value::Array(_)))
        || matches!(m.get("text"), Some(Value::Object(_)))
        || matches!(m.get("artSource"), Some(Value::String(_)))
        || (matches!(m.get("version"), Some(Value::String(_))) && m.contains_key("width"))
}

// ------------------------------------------------------------------------------------ typed view

/// A card object with typed accessors. The object itself is kept untouched.
#[derive(Debug, Clone, PartialEq)]
pub struct Card(pub Map<String, Value>);

macro_rules! num_fields {
    ($($fn_name:ident => $key:literal, $def:expr;)*) => {
        $(
            #[doc = concat!("`", $key, "` as a number (numeric strings read as numbers; default ", stringify!($def), ").")]
            pub fn $fn_name(&self) -> f64 { self.num_or($key, $def) }
        )*
    };
}
macro_rules! str_fields {
    ($($fn_name:ident => $key:literal, $def:expr;)*) => {
        $(
            #[doc = concat!("`", $key, "` as a string (default \"", $def, "\").")]
            pub fn $fn_name(&self) -> &str { self.str_or($key, $def) }
        )*
    };
}
macro_rules! opt_str_fields {
    ($($fn_name:ident => $key:literal;)*) => {
        $(
            #[doc = concat!("`", $key, "` when it is a string.")]
            pub fn $fn_name(&self) -> Option<&str> { self.0.get($key).and_then(Value::as_str) }
        )*
    };
}
macro_rules! bool_fields {
    ($($fn_name:ident => $key:literal, $def:expr;)*) => {
        $(
            #[doc = concat!("`", $key, "` as JavaScript truthiness (default ", stringify!($def), ").")]
            pub fn $fn_name(&self) -> bool { match self.0.get($key) { None => $def, v => js::truthy(v) } }
        )*
    };
}
macro_rules! obj_fields {
    ($($fn_name:ident => $key:literal;)*) => {
        $(
            #[doc = concat!("`", $key, "` when it is an object.")]
            pub fn $fn_name(&self) -> Option<&Map<String, Value>> { self.0.get($key).and_then(Value::as_object) }
        )*
    };
}

impl Card {
    /// Wraps a card value; a non-object gives an empty card.
    pub fn from_value(v: Value) -> Card {
        match v {
            Value::Object(m) => Card(m),
            _ => Card(Map::new()),
        }
    }
    pub fn into_value(self) -> Value {
        Value::Object(self.0)
    }
    pub fn get(&self, key: &str) -> Option<&Value> {
        self.0.get(key)
    }
    fn num_or(&self, key: &str, def: f64) -> f64 {
        self.0.get(key).and_then(to_number).unwrap_or(def)
    }
    fn str_or<'a>(&'a self, key: &str, def: &'a str) -> &'a str {
        self.0.get(key).and_then(Value::as_str).unwrap_or(def)
    }

    num_fields! {
        width => "width", 2010.0;
        height => "height", 2814.0;
        margin_x => "marginX", 0.0;
        margin_y => "marginY", 0.0;
        art_x => "artX", 0.0;
        art_y => "artY", 0.0;
        art_zoom => "artZoom", 1.0;
        art_rotate => "artRotate", 0.0;
        set_symbol_x => "setSymbolX", 0.0;
        set_symbol_y => "setSymbolY", 0.0;
        set_symbol_zoom => "setSymbolZoom", 1.0;
        watermark_x => "watermarkX", 0.0;
        watermark_y => "watermarkY", 0.0;
        watermark_zoom => "watermarkZoom", 1.0;
        watermark_opacity => "watermarkOpacity", 0.4;
        bottom_info_rotate => "bottomInfoRotate", 0.0;
        bottom_info_zoom => "bottomInfoZoom", 1.0;
        serial_x => "serialX", 0.0;
        serial_y => "serialY", 0.0;
        serial_scale => "serialScale", 1.0;
    }
    str_fields! {
        art_source => "artSource", "/img/blank.png";
        set_symbol_source => "setSymbolSource", "/img/blank.png";
        watermark_source => "watermarkSource", "/img/blank.png";
        watermark_left => "watermarkLeft", "none";
        watermark_right => "watermarkRight", "none";
    }
    opt_str_fields! {
        onload => "onload";
        bottom_info_color => "bottomInfoColor";
        sf_key => "sfKey";
        sf_auto_frame => "sfAutoFrame";
        sf_face => "sfFace";
        sf_frame_style => "sfFrameStyle";
        info_number => "infoNumber";
        info_rarity => "infoRarity";
        info_set => "infoSet";
        info_language => "infoLanguage";
        info_artist => "infoArtist";
        info_year => "infoYear";
        info_note => "infoNote";
    }
    bool_fields! {
        margins => "margins", false;
        landscape => "landscape", false;
        no_corners => "noCorners", false;
        shows_flavor_bar => "showsFlavorBar", false;
        art_grayscale => "artGrayscale", false;
        hide_bottom_info_border => "hideBottomInfoBorder", false;
        sf_engraved => "sfEngraved", false;
        sf_proxy => "sfProxy", false;
    }
    obj_fields! {
        text_boxes => "text";
        bottom_info => "bottomInfo";
        bottom_info_translate => "bottomInfoTranslate";
        art_bounds => "artBounds";
        set_symbol_bounds => "setSymbolBounds";
        watermark_bounds => "watermarkBounds";
        planeswalker => "planeswalker";
        saga => "saga";
        class => "class";
        dungeon => "dungeon";
        station => "station";
        qr_code => "qrCode";
        sf_dfc => "sfDFC";
        sf_fonts => "sfFonts";
        sf_set => "sfSet";
        sf_engine => "sfEngine";
    }

    /// `version` as the renderer reads it (`String(version ?? '')`).
    pub fn version(&self) -> String {
        match self.0.get("version") {
            None | Some(Value::Null) => String::new(),
            v => js::to_string(v),
        }
    }
    /// The frame layers, top first.
    pub fn frames(&self) -> &[Value] {
        self.0.get("frames").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[])
    }
    /// Typed frame layers.
    pub fn frame_layers(&self) -> Vec<FrameLayer<'_>> {
        self.frames().iter().filter_map(Value::as_object).map(FrameLayer).collect()
    }
    /// Alternate mana-symbol sets (script paths).
    pub fn mana_symbols(&self) -> Vec<&str> {
        self.0.get("manaSymbols").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default()
    }
    /// One text box by key.
    pub fn text_box(&self, key: &str) -> Option<TextBox<'_>> {
        self.text_boxes().and_then(|t| t.get(key)).and_then(Value::as_object).map(TextBox)
    }
    /// Every text box, in the order JavaScript iterates them.
    pub fn text_box_list(&self) -> Vec<(String, TextBox<'_>)> {
        let Some(t) = self.text_boxes() else { return vec![] };
        js::keys(t).into_iter().filter_map(|k| t.get(&k).and_then(Value::as_object).map(|b| (k.clone(), TextBox(b)))).collect()
    }
    /// The other face of a two-sided card.
    pub fn other_face(&self) -> Option<Card> {
        self.sf_dfc().and_then(|d| d.get("other")).and_then(Value::as_object).map(|m| Card(m.clone()))
    }
    /// Serial number fields as text.
    pub fn serial_number(&self) -> Option<String> {
        self.0.get("serialNumber").filter(|v| !v.is_null()).map(|v| js::to_string(Some(v)))
    }
    pub fn serial_total(&self) -> Option<String> {
        self.0.get("serialTotal").filter(|v| !v.is_null()).map(|v| js::to_string(Some(v)))
    }
}

/// A frame layer (`frames[i]`).
#[derive(Debug, Clone, Copy)]
pub struct FrameLayer<'a>(pub &'a Map<String, Value>);

impl<'a> FrameLayer<'a> {
    pub fn name(&self) -> Option<&'a str> {
        self.0.get("name").and_then(Value::as_str)
    }
    pub fn src(&self) -> Option<&'a str> {
        self.0.get("src").and_then(Value::as_str)
    }
    /// Mask image paths with their names.
    pub fn masks(&self) -> Vec<(Option<&'a str>, Option<&'a str>)> {
        self.0
            .get("masks")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_object).map(|m| (m.get("src").and_then(Value::as_str), m.get("name").and_then(Value::as_str))).collect())
            .unwrap_or_default()
    }
    pub fn bounds(&self) -> Option<Bounds> {
        self.0.get("bounds").and_then(Bounds::from_value)
    }
    pub fn og_bounds(&self) -> Option<Bounds> {
        self.0.get("ogBounds").and_then(Bounds::from_value)
    }
    /// Opacity 0–100 (default 100).
    pub fn opacity(&self) -> f64 {
        self.0.get("opacity").and_then(to_number).unwrap_or(100.0)
    }
    pub fn mode(&self) -> Option<&'a str> {
        self.0.get("mode").and_then(Value::as_str)
    }
    pub fn erase(&self) -> bool {
        js::truthy(self.0.get("erase"))
    }
    pub fn preserve_alpha(&self) -> bool {
        js::truthy(self.0.get("preserveAlpha"))
    }
    pub fn color_overlay_check(&self) -> bool {
        js::truthy(self.0.get("colorOverlayCheck"))
    }
    pub fn color_overlay(&self) -> Option<&'a str> {
        self.0.get("colorOverlay").and_then(Value::as_str)
    }
    pub fn hsl(&self) -> (f64, f64, f64) {
        let n = |k| self.0.get(k).and_then(to_number).unwrap_or(0.0);
        (n("hslHue"), n("hslSaturation"), n("hslLightness"))
    }
    pub fn complementary(&self) -> Option<&'a Value> {
        self.0.get("complementary")
    }
    pub fn no_default_mask(&self) -> bool {
        js::truthy(self.0.get("noDefaultMask"))
    }
    pub fn stretch(&self) -> Option<&'a Value> {
        self.0.get("stretch")
    }
    pub fn sf_role(&self) -> Option<&'a str> {
        self.0.get("sfRole").and_then(Value::as_str)
    }
    pub fn sf_style_layer(&self) -> Option<&'a Value> {
        self.0.get("sfStyleLayer")
    }
}

/// `{x, y, width, height}` as fractions of the card.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Bounds {
    pub fn from_value(v: &Value) -> Option<Bounds> {
        let m = v.as_object()?;
        let n = |k| m.get(k).and_then(to_number).unwrap_or(0.0);
        Some(Bounds { x: n("x"), y: n("y"), width: n("width"), height: n("height") })
    }
}

/// A text box (`text.<key>` or `bottomInfo.<key>`).
#[derive(Debug, Clone, Copy)]
pub struct TextBox<'a>(pub &'a Map<String, Value>);

macro_rules! box_num {
    ($($fn_name:ident => $key:literal;)*) => { $( pub fn $fn_name(&self) -> Option<f64> { self.0.get($key).and_then(to_number) } )* };
}
macro_rules! box_bool {
    ($($fn_name:ident => $key:literal;)*) => { $( pub fn $fn_name(&self) -> bool { js::truthy(self.0.get($key)) } )* };
}
macro_rules! box_str {
    ($($fn_name:ident => $key:literal;)*) => { $( pub fn $fn_name(&self) -> Option<&'a str> { self.0.get($key).and_then(Value::as_str) } )* };
}

impl<'a> TextBox<'a> {
    /// The box text as the renderer reads it (`String(text ?? '')`).
    pub fn text(&self) -> String {
        match self.0.get("text") {
            None | Some(Value::Null) => String::new(),
            v => js::to_string(v),
        }
    }
    box_num! {
        x => "x"; y => "y"; width => "width"; height => "height"; size => "size"; font_size => "fontSize";
        rotation => "rotation"; line_spacing => "lineSpacing"; kerning => "kerning";
        shadow_x => "shadowX"; shadow_y => "shadowY"; shadow_blur => "shadowBlur"; outline_width => "outlineWidth";
        arc_radius => "arcRadius"; arc_start => "arcStart";
    }
    box_bool! {
        one_line => "oneLine"; bounded => "bounded"; all_caps => "allCaps"; vertical => "vertical";
        no_vertical_center => "noVerticalCenter"; mana_cost => "manaCost"; sf_pt_baseline => "sfPtBaseline";
    }
    box_str! {
        name => "name"; font => "font"; font_style => "fontStyle"; color => "color"; align => "align";
        justify => "justify"; shadow_color => "shadowColor"; outline_color => "outlineColor";
        mana_prefix => "manaPrefix"; conditional_color => "conditionalColor";
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn parse(s: &str) -> Value {
        serde_json::from_str(s).unwrap()
    }

    #[test]
    fn normalize_defaults_and_numeric_strings() {
        let c = parse(r#"{"frames":[{"name":"x"}],"artZoom":"1.5","artX":"abc","width":"","mystery":{"a":1.50},"bottomInfoRotate":"nope"}"#);
        let n = normalize(&c);
        assert_eq!(n["artZoom"], js::num(1.5));
        assert_eq!(n["artX"], js::int(0));
        assert_eq!(n["width"], js::int(2010));
        assert_eq!(n["bottomInfoRotate"], json!("nope"));
        assert_eq!(n["version"], json!(""));
        assert_eq!(n["text"], json!({}));
        assert_eq!(serde_json::to_string(&n["mystery"]).unwrap(), r#"{"a":1.50}"#);
        // Unknown and known keys keep their place; defaults go after.
        let keys: Vec<&String> = n.as_object().unwrap().keys().collect();
        assert_eq!(keys[0], "frames");
        assert_eq!(keys[5], "bottomInfoRotate");
    }

    #[test]
    fn normalize_envelope_and_junk() {
        let env = json!({"format": CARD_FORMAT, "version": 2, "card": {"version": 5}});
        assert_eq!(normalize(&env)["version"], json!("5"));
        assert_eq!(normalize(&json!([1, 2]))["width"], js::int(2010));
        assert_eq!(normalize(&json!({"version": [1, 2]}))["version"], json!("1,2"));
        assert_eq!(normalize(&json!({"bottomInfo": null}))["bottomInfo"], json!({}));
        assert_eq!(normalize(&json!({"height": -3}))["height"], js::int(2814));
        assert_eq!(normalize(&json!({"width": "1e400"}))["width"], Value::Null);
    }

    #[test]
    fn numbers_keep_their_text() {
        // (serde_json writes an exponent as e+N / e-N, the form JavaScript writes; "1e5" or "1E5"
        // typed by hand come back as "1e+5", the same number.)
        let src = r#"{"a":0.07661691542288557,"b":2010,"c":"12","d":1e+5,"e":1.0,"f":12345678901234567890123}"#;
        let v = parse(src);
        assert_eq!(serde_json::to_string(&v).unwrap(), src);
        let n = normalize(&v);
        let s = serde_json::to_string(&n).unwrap();
        assert!(s.starts_with(src.trim_end_matches('}')));
    }

    #[test]
    fn typed_accessors() {
        let c = Card::from_value(parse(
            r#"{"width":"1000","artRotate":"90","version":"m15","text":{"title":{"name":"Title","text":"Bolt","x":0.1,"oneLine":true}},"frames":[{"name":"F","src":"/img/a.png","masks":[{"src":"/img/m.png","name":"Rules"}],"bounds":{"x":0,"y":0.5,"width":1,"height":0.5},"opacity":"50"}],"sfDFC":{"other":{"version":"back"}}}"#,
        ));
        assert_eq!(c.width(), 1000.0);
        assert_eq!(c.art_rotate(), 90.0);
        assert_eq!(c.height(), 2814.0);
        assert_eq!(c.version(), "m15");
        assert_eq!(c.text_box("title").unwrap().text(), "Bolt");
        assert!(c.text_box("title").unwrap().one_line());
        let l = c.frame_layers();
        assert_eq!(l[0].masks()[0].1, Some("Rules"));
        assert_eq!(l[0].opacity(), 50.0);
        assert_eq!(l[0].bounds().unwrap().y, 0.5);
        assert_eq!(c.other_face().unwrap().version(), "back");
        assert!(!c.shows_flavor_bar(), "a missing showsFlavorBar means false");
        assert!(is_card_like(&c.into_value()));
        assert!(!is_card_like(&json!({"format": CARD_FORMAT, "frames": []})));
    }
}
