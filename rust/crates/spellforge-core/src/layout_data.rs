//! Layout data the editor settles when a layout script loads or its inputs change
//! (planeswalker abilities, saga chapters, class levels). Port of engine/catalog/layout-data.js.
//!
//! The editor keeps these layouts in number inputs (heights in px). Every change goes through
//! them, so values are rounded to whole px and back to 4 decimals each time; these functions
//! reproduce that, so cards come out with the same numbers.

use crate::js::{self, Jv};
use crate::jsre::Regex;
use serde_json::{json, Map, Value};
use std::sync::OnceLock;

type Obj = Map<String, Value>;

fn height_of(card: &Obj) -> f64 {
    js::to_number(card.get("height"))
}

/// px of a card-height fraction, rounded the way the editor's inputs are.
pub fn h_px(card: &Obj, f: f64) -> f64 {
    js::round(f * height_of(card))
}

/// A px input read back as a fraction of the card height, to 4 decimals.
pub fn from_px(card: &Obj, v: f64) -> f64 {
    let int = js::parse_int10(&js::num_to_string(v));
    js::parse_float(&js::to_fixed(int / height_of(card), 4))
}

fn text_box<'a>(card: &'a Obj, key: &str) -> Option<&'a Value> {
    card.get("text").and_then(|t| t.get(key))
}

fn text_box_mut<'a>(card: &'a mut Obj, key: &str) -> Option<&'a mut Obj> {
    card.get_mut("text").and_then(|t| t.get_mut(key)).and_then(Value::as_object_mut)
}

/// `arr[i] = v` on an array field, growing the array as JavaScript does.
fn set_index(obj: &mut Obj, field: &str, i: usize, v: Value) {
    if !matches!(obj.get(field), Some(Value::Array(_))) {
        // (JavaScript would throw here; the array is created instead.)
        obj.insert(field.to_string(), Value::Array(vec![]));
    }
    let arr = obj.get_mut(field).and_then(Value::as_array_mut).unwrap();
    while arr.len() < i {
        arr.push(Value::Null); // a hole, written as null
    }
    if i < arr.len() {
        arr[i] = v;
    } else {
        arr.push(v);
    }
}

fn index_of<'a>(obj: Option<&'a Value>, field: &str, i: usize) -> Option<&'a Value> {
    obj.and_then(|o| o.get(field)).and_then(|a| a.as_array()).and_then(|a| a.get(i))
}

/// The editor's planeswalker inputs: (heights px, costs, shifts px).
pub struct PlaneswalkerInputs {
    pub heights: Vec<f64>,
    pub costs: Vec<Jv>,
    pub shifts: Vec<f64>,
}

/// The editor's planeswalker inputs as they stand for this card.
pub fn planeswalker_inputs(card: &Obj) -> PlaneswalkerInputs {
    let default_pw = json!({"abilities": ["", "", "", ""], "abilityAdjust": [0, 0, 0, 0]});
    let pw = match card.get("planeswalker") {
        v if js::truthy(v) => v.unwrap(),
        _ => &default_pw,
    };
    let mut out = PlaneswalkerInputs { heights: vec![], costs: vec![], shifts: vec![] };
    for i in 0..4 {
        let b = text_box(card, &format!("ability{i}"));
        out.heights.push(if js::truthy(b) { js::round(js::to_number(b.unwrap().get("height")) * height_of(card)) } else { 0.0 });
        out.costs.push(match index_of(Some(pw), "abilities", i) {
            None | Some(Value::Null) => Jv::Val(Value::from("")),
            Some(v) => Jv::Val(v.clone()),
        });
        let adj = index_of(Some(pw), "abilityAdjust", i);
        let f = if js::truthy(adj) { js::to_number(adj) } else { 0.0 };
        out.shifts.push(h_px(card, f));
    }
    out
}

/// Planeswalker ability layout from the editor's per-ability inputs.
pub fn apply_planeswalker_inputs(card: &mut Obj, inputs: &PlaneswalkerInputs) {
    if !js::truthy(card.get("planeswalker")) || !js::truthy(card.get("text")) || !js::truthy(text_box(card, "ability0")) {
        return;
    }
    let height = height_of(card);
    let mut y = Jv::of(text_box(card, "ability0").and_then(|b| b.get("y")));
    let mut count = 0i64;
    {
        let Some(pw) = card.get_mut("planeswalker").and_then(Value::as_object_mut) else { return };
        pw.insert("x".into(), js::num(0.1167));
        pw.insert("width".into(), js::num(0.8094));
        pw.insert("count".into(), js::int(0));
    }
    for i in 0..4 {
        let cost = inputs.costs[i].string();
        let h = from_px(card, inputs.heights[i]);
        {
            let pw = card.get_mut("planeswalker").and_then(Value::as_object_mut).unwrap();
            set_index(pw, "abilities", i, Value::String(cost.clone()));
            set_index(pw, "abilityAdjust", i, js::num(inputs.shifts[i] / height));
        }
        let key = format!("ability{i}");
        if !js::truthy(text_box(card, &key)) {
            continue;
        }
        let (bx, bw) = {
            let b = text_box(card, &key).unwrap();
            (Jv::of(b.get("x")), Jv::of(b.get("width")))
        };
        let (mut orig_x, mut orig_w) = {
            let pw = card.get("planeswalker").unwrap();
            (Jv::of(pw.get("orig_ability_textbox_x")), Jv::of(pw.get("orig_ability_textbox_width")))
        };
        let mut new_xw: Option<(Jv, Jv)> = None;
        if cost.is_empty() {
            if !orig_x.truthy() {
                orig_x = bx.clone();
                orig_w = bw.clone();
                let pw = card.get_mut("planeswalker").and_then(Value::as_object_mut).unwrap();
                js::set(pw, "orig_ability_textbox_x", orig_x.clone());
                js::set(pw, "orig_ability_textbox_width", orig_w.clone());
            }
            new_xw = Some((Jv::Num(orig_x.num() - 0.044), orig_w.add(&Jv::Num(0.044))));
        } else if orig_x.truthy() {
            new_xw = Some((orig_x, orig_w));
        }
        if h > 0.0 {
            count += 1;
            card.get_mut("planeswalker").and_then(Value::as_object_mut).unwrap().insert("count".into(), js::int(count));
        }
        let b = text_box_mut(card, &key).unwrap();
        js::set(b, "y", y.clone());
        if let Some((x, w)) = new_xw {
            js::set(b, "x", x);
            js::set(b, "width", w);
        }
        b.insert("height".into(), js::num(h));
        y = y.add(&Jv::Num(h));
    }
}

/// Saga chapter layout from the editor's inputs (heights px, chapter counts).
pub fn apply_saga_inputs(card: &mut Obj, heights: &[f64], chapters: &[Jv]) {
    if !js::truthy(card.get("saga")) || !js::truthy(card.get("text")) || !js::truthy(text_box(card, "ability0")) {
        return;
    }
    let mut y = Jv::of(text_box(card, "ability0").and_then(|b| b.get("y")));
    let mut count = 0i64;
    if let Some(s) = card.get_mut("saga").and_then(Value::as_object_mut) {
        s.insert("count".into(), js::int(0));
    }
    for i in 0..4 {
        let h = from_px(card, heights.get(i).copied().unwrap_or(f64::NAN));
        if let Some(s) = card.get_mut("saga").and_then(Value::as_object_mut) {
            set_index(s, "abilities", i, Value::String(chapters.get(i).cloned().unwrap_or(Jv::Undef).string()));
        }
        let key = format!("ability{i}");
        if !js::truthy(text_box(card, &key)) {
            continue;
        }
        if h > 0.0 {
            count += 1;
            if let Some(s) = card.get_mut("saga").and_then(Value::as_object_mut) {
                s.insert("count".into(), js::int(count));
            }
        }
        let b = text_box_mut(card, &key).unwrap();
        js::set(b, "y", y.clone());
        b.insert("height".into(), js::num(h));
        y = y.add(&Jv::Num(h));
    }
}

fn word_count(text: &str) -> usize {
    static PAREN: OnceLock<Regex> = OnceLock::new();
    static WS: OnceLock<Regex> = OnceLock::new();
    let stripped = PAREN.get_or_init(|| Regex::new(r"\([^)]*\)", "g")).replace(text, "");
    WS.get_or_init(|| Regex::new(r"\s+", "")).split(js::trim(&stripped)).len()
}

/// Shares the saga's height between its chapters by word count (each gets at least 15%), then
/// settles the layout as the editor's inputs would.
pub fn size_saga_chapters(card: &mut Obj) {
    let t = card.get("text");
    let saga = card.get("saga");
    if !js::truthy(saga) || !js::truthy(t.and_then(|t| t.get("ability0"))) || !js::truthy(t.and_then(|t| t.get("type"))) {
        return;
    }
    let t = t.unwrap();
    let max = js::to_number(t["type"].get("y")) - js::to_number(t["ability0"].get("y"));
    let count = js::to_number(saga.unwrap().get("count"));
    let mut words: Vec<(usize, usize)> = vec![];
    let mut i = 0usize;
    while (i as f64) < count && i < 1000 {
        let b = t.get(format!("ability{i}"));
        if js::truthy(b) {
            words.push((i, word_count(&js::to_string(b.unwrap().get("text")))));
        }
        i += 1;
    }
    let total: usize = words.iter().map(|w| w.1).sum();
    let min = max * 0.15;
    let free = max - min * words.len() as f64;
    for (i, n) in &words {
        if let Some(b) = text_box_mut(card, &format!("ability{i}")) {
            b.insert("height".into(), js::num(min + (*n as f64 / total as f64) * free));
        }
    }
    // for (let i = saga.count; i < 4; i++): the key is "ability" + the number as JS prints it.
    let mut k = count;
    let mut guard = 0;
    while k < 4.0 && guard < 1000 {
        let key = format!("ability{}", js::num_to_string(k));
        if js::truthy(text_box(card, &key)) {
            text_box_mut(card, &key).unwrap().insert("height".into(), js::int(0));
        }
        k += 1.0;
        guard += 1;
    }
    let heights: Vec<f64> = (0..4)
        .map(|i| match text_box(card, &format!("ability{i}")) {
            b if js::truthy(b) => js::round(js::to_number(b.unwrap().get("height")) * height_of(card)),
            _ => 0.0,
        })
        .collect();
    let chapters: Vec<Jv> = (0..4).map(|i| Jv::of(index_of(card.get("saga"), "abilities", i))).collect();
    apply_saga_inputs(card, &heights, &chapters);
}

/// The editor's class-level height inputs as they stand for this card (px).
pub fn class_inputs(card: &Obj) -> Vec<f64> {
    (0..4)
        .map(|i| match text_box(card, &format!("level{i}c")) {
            b if js::truthy(b) => js::round(js::to_number(b.unwrap().get("height")) * height_of(card)),
            _ => 0.0,
        })
        .collect()
}

/// Header placement of a class layout, by card version.
pub fn class_header(version: Option<&Value>) -> Value {
    if version.and_then(Value::as_str) == Some("classStoneCutterDeluxe") {
        json!({"x": 0.524, "width": 0.4})
    } else {
        json!({"x": 0.5014, "width": 0.422})
    }
}

/// Class level layout from the editor's height inputs (px).
pub fn apply_class_inputs(card: &mut Obj, heights: &[f64]) {
    if !js::truthy(card.get("text")) || !js::truthy(text_box(card, "level0c")) {
        return;
    }
    let header = class_header(card.get("version"));
    card.insert("class".into(), header);
    let mut count = 0usize;
    let mut y = Jv::of(text_box(card, "level0c").and_then(|b| b.get("y")));
    for i in 0..4 {
        let h = from_px(card, heights.get(i).copied().unwrap_or(f64::NAN));
        let ck = format!("level{i}c");
        if let Some(c) = text_box_mut(card, &ck) {
            let v = if h != 0.0 && !h.is_nan() { js::num(h) } else { js::int(if i == 0 { 1 } else { 0 }) };
            c.insert("height".into(), v);
        }
        if i > 0 {
            let shown = h > 0.0;
            if shown {
                count += 1;
            }
            let label_y = if shown { Jv::Num(y.num() - 0.0361) } else { Jv::Num(2.0) };
            for k in [format!("level{i}a"), format!("level{i}b")] {
                if js::truthy(text_box(card, &k)) {
                    js::set(text_box_mut(card, &k).unwrap(), "y", label_y.clone());
                }
            }
            if js::truthy(text_box(card, &ck)) {
                js::set(text_box_mut(card, &ck).unwrap(), "y", if shown { y.clone() } else { Jv::Num(2.0) });
            }
        }
        y = y.add(&Jv::Num(h + 0.0481));
    }
    let lk = format!("level{count}c");
    if count > 0 && js::truthy(text_box(card, &lk)) {
        let fill = 0.8368 - js::to_number(text_box(card, &lk).unwrap().get("y"));
        text_box_mut(card, &lk).unwrap().insert("height".into(), js::num(if fill <= 0.0 { 0.05 } else { fill }));
    }
}

/// Settles a card's planeswalker / saga / class layout as the editor does when the layout script
/// loads. `scripts` are the layout script paths (default: the card's `onload`).
pub fn settle_layout_data(card: &mut Obj, scripts: &[String]) {
    let list: Vec<String> = if !scripts.is_empty() {
        scripts.to_vec()
    } else if js::truthy(card.get("onload")) {
        vec![js::to_string(card.get("onload"))]
    } else {
        vec![]
    };
    for path in list {
        if path.ends_with("versionPlaneswalker.js") {
            if js::truthy(card.get("planeswalker")) && js::truthy(card.get("text")) && js::truthy(text_box(card, "ability0")) {
                let inputs = planeswalker_inputs(card);
                apply_planeswalker_inputs(card, &inputs);
            }
        } else if path.ends_with("versionSaga.js") {
            if js::truthy(card.get("saga")) && js::truthy(card.get("text")) && js::truthy(text_box(card, "ability0")) {
                size_saga_chapters(card);
            }
        } else if path.ends_with("versionClass.js") && js::truthy(card.get("text")) && js::truthy(text_box(card, "level0c")) {
            let h = class_inputs(card);
            apply_class_inputs(card, &h);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn obj(v: Value) -> Obj {
        v.as_object().unwrap().clone()
    }

    #[test]
    fn px_round_trip() {
        let c = obj(json!({"height": 2814}));
        assert_eq!(h_px(&c, 0.0162), 46.0);
        assert_eq!(from_px(&c, 46.0), 0.0163);
        assert!(from_px(&obj(json!({"height": "x"})), 4.0).is_nan());
    }

    #[test]
    fn planeswalker_layout() {
        let mut c = obj(json!({
            "height": 2814,
            "planeswalker": {"abilities": ["+1", "", "-3", ""], "abilityAdjust": [0, 0, 0, 0]},
            "text": {"ability0": {"y": 0.6, "x": 0.18, "width": 0.7, "height": 0.1},
                     "ability1": {"y": 0, "x": 0.18, "width": 0.7, "height": 0.1},
                     "ability2": {"y": 0, "x": 0.18, "width": 0.7, "height": 0.05},
                     "ability3": {"y": 0, "x": 0.18, "width": 0.7, "height": 0}}
        }));
        let inputs = planeswalker_inputs(&c);
        assert_eq!(inputs.heights, vec![281.0, 281.0, 141.0, 0.0]);
        apply_planeswalker_inputs(&mut c, &inputs);
        let pw = &c["planeswalker"];
        assert_eq!(pw["count"], json!(3));
        assert_eq!(pw["abilities"], json!(["+1", "", "-3", ""]));
        assert_eq!(c["text"]["ability1"]["y"], js::num(0.6 + 0.0999));
        assert_eq!(c["text"]["ability1"]["x"], js::num(0.18 - 0.044));
        assert_eq!(c["text"]["ability1"]["width"], js::num(0.7 + 0.044));
        assert_eq!(c["text"]["ability2"]["x"], js::num(0.18));
    }

    #[test]
    fn string_y_concatenates_like_js() {
        let mut c = obj(json!({"height": 2814, "saga": {"abilities": [1, 1, 0, 0], "count": 2},
            "text": {"ability0": {"y": "0.5", "height": 0.1, "text": "a b"}, "ability1": {"y": 0, "height": 0.1, "text": "c"}, "type": {"y": 0.9}}}));
        apply_saga_inputs(&mut c, &[281.0, 281.0, 0.0, 0.0], &[Jv::Num(1.0), Jv::Num(1.0), Jv::Num(0.0), Jv::Num(0.0)]);
        assert_eq!(c["text"]["ability1"]["y"], json!("0.50.0999"));
    }

    #[test]
    fn saga_sizing_and_class() {
        let mut c = obj(json!({"height": 2814, "saga": {"abilities": [1, 1, 0, 0], "count": 2},
            "text": {"ability0": {"y": 0.3, "height": 0.1, "text": "one two three (reminder here)"}, "ability1": {"y": 0, "height": 0.1, "text": "four"}, "type": {"y": 0.9}}}));
        size_saga_chapters(&mut c);
        assert_eq!(c["saga"]["count"], json!(2));
        assert_eq!(c["saga"]["abilities"], json!(["1", "1", "0", "0"]));
        let mut k = obj(json!({"height": 2814, "version": "class", "text": {"level0c": {"y": 0.5, "height": 0.1}, "level1a": {"y": 0}, "level1c": {"y": 0, "height": 0.05}}}));
        let h = class_inputs(&k);
        apply_class_inputs(&mut k, &h);
        assert_eq!(k["class"], json!({"x": 0.5014, "width": 0.422}));
        assert_eq!(k["text"]["level1c"]["y"], js::num(0.5 + 0.0999 + 0.0481));
    }
}
