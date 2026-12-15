//! Card import from Scryfall card objects (and Spellforge's simple card specs), with the same text,
//! layout data and frame choices as Card Conjurer's import. Port of engine/catalog/scryfall.js.
//!
//! Steps, in the order the editor runs them:
//!  1. the frame style's pack is loaded and its frame version applied (needs the frame catalog:
//!     done by the JS engine; [`card_from_scryfall`] reports `needs: "catalog"` when asked for it);
//!  2. the card's text boxes are filled from the Scryfall object ([`apply_scryfall_text`]);
//!  3. auto-frame rebuilds the frame layers from the new text;
//!  4. art and set symbol are placed (fitted later by the caller, who can measure the images).

use crate::autoframe::{auto_frame_card, frame_style_config, AutoFrameOptions};
use crate::js::{self, Jv};
use crate::jsre::{replace_first_str, Regex};
use crate::layout_data::{apply_planeswalker_inputs, h_px, planeswalker_inputs, size_saga_chapters};
use serde_json::{json, Map, Value};
use std::sync::OnceLock;

type Obj = Map<String, Value>;

macro_rules! re {
    ($pat:expr, $flags:expr) => {{
        static R: OnceLock<Regex> = OnceLock::new();
        R.get_or_init(|| Regex::new($pat, $flags))
    }};
}

fn get<'a>(o: &'a Value, k: &str) -> Option<&'a Value> {
    o.get(k)
}

/// `v || fallback` as a value.
fn or(v: Option<&Value>, fallback: Value) -> Value {
    if js::truthy(v) {
        v.unwrap().clone()
    } else {
        fallback
    }
}

fn or_empty(v: Option<&Value>) -> Value {
    or(v, Value::from(""))
}

/// `String(v || '')`.
fn s_or(v: Option<&Value>) -> String {
    js::str_or(v, "")
}

/// Template-literal text of a value (`${v}`): undefined prints "undefined".
fn tpl(v: Option<&Value>) -> String {
    js::to_string(v)
}

fn replace_first(s: &str, from: &str, to: &str) -> String {
    s.replacen(from, to, 1)
}

// ---------------------------------------------------------------------------- small text helpers

/// Typographic quotes, the way the editor converts typed quotes.
pub fn curly_quotes(input: &str) -> String {
    let mut s = input.replace(" '", " ‘");
    if s.starts_with('\'') {
        s = format!("‘{}", &s[1..]);
    }
    s = s.replace('\'', "’");
    s = s.replace(" \"", " “");
    s = s.replace("\" ", "” ");
    s = replace_first(&s, ".\"", ".”");
    if s.ends_with('"') {
        s = format!("{}”", &s[..s.len() - 1]);
    }
    s = s.replace("\")", "”)");
    s.replace('"', "“")
}

/// Colours (W U B R G) named inside {..} mana symbols of a text.
pub fn colors_of(text: &str) -> Vec<String> {
    // A colour letter between a '{' and the next '}' (no '}' in between).
    let mut found = [false; 5];
    let pieces: Vec<&str> = text.split('}').collect();
    for piece in &pieces[..pieces.len().saturating_sub(1)] {
        if let Some(open) = piece.find('{') {
            let inner = &piece[open + 1..];
            for (i, c) in ['W', 'U', 'B', 'R', 'G'].iter().enumerate() {
                if inner.contains(*c) {
                    found[i] = true;
                }
            }
        }
    }
    ['W', 'U', 'B', 'R', 'G'].iter().zip(found).filter(|(_, f)| *f).map(|(c, _)| c.to_string()).collect()
}

/// Roman numeral for a positive whole number (saga chapters).
pub fn roman_numeral(n: u32) -> String {
    roman_numeral_f(n as f64)
}

/// [`roman_numeral`] for any positive number (fractions leave a remainder that is dropped, as in JS).
pub fn roman_numeral_f(n: f64) -> String {
    let table = [(1000.0, "M"), (900.0, "CM"), (500.0, "D"), (400.0, "CD"), (100.0, "C"), (90.0, "XC"), (50.0, "L"), (40.0, "XL"), (10.0, "X"), (9.0, "IX"), (5.0, "V"), (4.0, "IV"), (1.0, "I")];
    let mut rest = n;
    let mut out = String::new();
    for (value, letters) in table {
        while rest >= value {
            out.push_str(letters);
            rest -= value;
        }
    }
    out
}

/// First "(...)" of an ability gets italic tags; only the first pair is touched.
pub fn italicize_first_reminder(s: &str) -> String {
    replace_first(&replace_first(s, "(", "{i}("), ")", "){/i}")
}

fn minus_to_hyphen(s: &str) -> String {
    replace_first(s, "−", "-")
}

// ---------------------------------------------------------------------------- input shapes

/// A Spellforge card spec as the Scryfall-shaped object the importer reads.
pub fn spec_to_scryfall(spec: &Value) -> Value {
    let empty = json!({});
    let s = if js::truthy(Some(spec)) { spec } else { &empty };
    let not_nullish = |k: &str| !matches!(get(s, k), None | Some(Value::Null));
    let has_pt = not_nullish("power") || not_nullish("toughness");
    let mut m = Obj::new();
    m.insert("object".into(), json!("card"));
    m.insert("layout".into(), json!("normal"));
    m.insert("lang".into(), Value::String(js::str_or(get(s, "language"), "en").to_lowercase()));
    m.insert("name".into(), or(get(s, "name"), json!("Untitled")));
    m.insert("mana_cost".into(), or_empty(get(s, "manaCost")));
    m.insert("type_line".into(), or_empty(get(s, "typeLine")));
    m.insert("oracle_text".into(), or_empty(get(s, "rules")));
    if js::truthy(get(s, "flavor")) {
        m.insert("flavor_text".into(), get(s, "flavor").unwrap().clone());
    }
    let nn = |k: &str| match get(s, k) {
        None | Some(Value::Null) => String::new(),
        v => js::to_string(v),
    };
    if has_pt {
        m.insert("power".into(), Value::String(nn("power")));
        m.insert("toughness".into(), Value::String(nn("toughness")));
    }
    if not_nullish("loyalty") {
        m.insert("loyalty".into(), Value::String(js::to_string(get(s, "loyalty"))));
    }
    let mana = s_or(get(s, "manaCost"));
    m.insert("colors".into(), json!(colors_of(&mana)));
    m.insert("color_identity".into(), json!(colors_of(&format!("{} {}", mana, s_or(get(s, "rules"))))));
    m.insert("artist".into(), or_empty(get(s, "artist")));
    m.insert("set".into(), Value::String(js::str_or(get(s, "setCode"), "cus").to_lowercase()));
    m.insert("rarity".into(), or(get(s, "rarity"), json!("common")));
    m.insert("collector_number".into(), or_empty(get(s, "collectorNumber")));
    if js::truthy(get(s, "art")) {
        m.insert("image_uris".into(), json!({ "art_crop": get(s, "art").unwrap() }));
    }
    Value::Object(m)
}

/// Card text pasted as plain lines (name and cost, type line, rules..., P/T last).
pub fn scryfall_card_from_text(text: &str) -> Value {
    let mut lines: Vec<String> = js::trim(text).split('\n').map(|l| js::trim(l).to_string()).filter(|l| !l.is_empty()).collect();
    let mut out = Obj::new();
    if lines.is_empty() {
        out.insert("lang".into(), json!("en"));
        return Value::Object(out);
    }
    let mut name = lines.remove(0);
    let mut cost = None;
    if let Some(brace) = name.find('{').filter(|&b| b > 0) {
        cost = Some(js::trim(&name[brace..]).to_string());
        name = js::trim(&name[..brace]).to_string();
    }
    out.insert("name".into(), Value::String(name));
    out.insert("lang".into(), json!("en"));
    if let Some(c) = cost {
        out.insert("mana_cost".into(), Value::String(c));
    }
    if !lines.is_empty() {
        out.insert("type_line".into(), Value::String(js::trim(&lines.remove(0)).to_string()));
    }
    if lines.is_empty() {
        return Value::Object(out);
    }
    if let Some(m) = re!(r"[0-9+\-*]+\/[0-9+*]+", "").exec(lines.last().unwrap()) {
        let whole = m.str(0);
        let mut parts = whole.split('/');
        out.insert("power".into(), Value::String(parts.next().unwrap_or("").to_string()));
        out.insert("toughness".into(), Value::String(parts.next().unwrap_or("").to_string()));
        lines.pop();
    }
    out.insert("oracle_text".into(), Value::String(lines.join("\n")));
    Value::Object(out)
}

/// `o[k] = v` where v may be undefined (removed).
fn assign(o: &mut Obj, k: &str, v: Option<Value>) {
    match v {
        Some(x) => {
            o.insert(k.into(), x);
        }
        None => {
            o.shift_remove(k);
        }
    }
}

/// Printed text replaces Oracle text for printed / non-English cards.
fn use_printed(o: &mut Obj, card_lang: Option<&Value>) {
    if !js::loose_eq_str(card_lang, "en") || js::truthy(o.get("printed_name")) {
        let pick = |o: &Obj, a: &str, b: &str| if js::truthy(o.get(a)) { o.get(a).cloned() } else { o.get(b).cloned() };
        let t = pick(o, "printed_text", "oracle_text");
        assign(o, "oracle_text", t);
        let n = pick(o, "printed_name", "name");
        assign(o, "name", n);
        let ty = pick(o, "printed_type_line", "type_line");
        assign(o, "type_line", ty);
    }
}

/// The importable entries of a Scryfall card object: the card itself, or each face of a
/// multi-faced card (faces take the card's set, rarity, number, language and layout).
pub fn scryfall_faces(obj: &Value) -> Vec<Value> {
    let raws: Vec<Value> = match obj {
        Value::Array(a) => a.clone(),
        other => vec![other.clone()],
    };
    let mut list = Vec::new();
    for raw in raws {
        let Value::Object(card) = raw else { continue };
        if let Some(Value::Array(faces)) = card.get("card_faces") {
            for face in faces {
                let Value::Object(mut f) = face.clone() else { continue };
                for k in ["set", "rarity", "collector_number", "lang", "layout"] {
                    assign(&mut f, k, card.get(k).cloned());
                }
                use_printed(&mut f, card.get("lang"));
                if !js::truthy(f.get("image_uris")) {
                    assign(&mut f, "image_uris", card.get("image_uris").cloned());
                }
                list.push(Value::Object(f));
            }
        } else {
            let mut c = card;
            let lang = c.get("lang").cloned();
            use_printed(&mut c, lang.as_ref());
            if !js::truthy(c.get("layout")) {
                c.insert("layout".into(), json!("normal"));
            }
            list.push(Value::Object(c));
        }
    }
    list
}

/// Index of the entry the importer opens first: the first with a real type line.
pub fn first_import_index(list: &[Value]) -> usize {
    list.iter().position(|c| js::truthy(Some(c)) && js::truthy(c.get("type_line")) && !js::loose_eq_str(c.get("type_line"), "Card")).unwrap_or(0)
}

/// Root-relative path of an official set symbol.
pub fn set_symbol_path(code: Option<&Value>, rarity: Option<&Value>) -> String {
    let mut set = s_or(code).to_lowercase();
    if set.is_empty() {
        set = "cmd".into();
    }
    let mut r = s_or(rarity).to_lowercase();
    for (a, b) in [("uncommon", "u"), ("common", "c"), ("rare", "r"), ("mythic", "m")] {
        r = replace_first(&r, a, b);
    }
    if r.is_empty() {
        r = "c".into();
    }
    if ["a22", "a23", "j22", "hlw"].contains(&set.as_str()) {
        return format!("/img/setSymbols/custom/{set}-{r}.png");
    }
    if ["cc", "logan", "joe"].contains(&set.as_str()) {
        return format!("/img/setSymbols/custom/{set}-{r}.svg");
    }
    let alias = match set.as_str() {
        "anb" => "ana",
        "tsb" => "tsp",
        "pmei" => "sld",
        other => other,
    };
    format!("/img/setSymbols/official/{alias}-{r}.svg")
}

// ---------------------------------------------------------------------------- layout parsers

/// One face's text, as `multiFacedParts` reads it.
#[derive(Debug, Clone)]
pub struct FacePart {
    pub name: Value,
    pub ty: Value,
    pub rules: Value,
    pub mana: Value,
    pub pt: String,
    pub defense: Value,
    pub flavor: Value,
}

impl FacePart {
    fn to_value(&self) -> Value {
        json!({ "name": self.name, "type": self.ty, "rules": self.rules, "mana": self.mana, "pt": self.pt, "defense": self.defense, "flavor": self.flavor })
    }
}

fn face_part(f: &Value) -> FacePart {
    FacePart {
        name: or_empty(f.get("name")),
        ty: or_empty(f.get("type_line")),
        rules: or_empty(f.get("oracle_text")),
        mana: or_empty(f.get("mana_cost")),
        pt: if js::truthy(f.get("power")) { format!("{}/{}", tpl(f.get("power")), tpl(f.get("toughness"))) } else { String::new() },
        defense: or_empty(f.get("defense")),
        flavor: or_empty(f.get("flavor_text")),
    }
}

/// Front and back of a two-part card (faces of the object, or the other face in `list`).
pub fn multi_faced_parts(entry: &Value, list: &[Value]) -> Option<(FacePart, FacePart)> {
    let faces: &[Value] = entry.get("card_faces").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
    let mut front = faces.first();
    let mut back = faces.get(1);
    if entry.get("object").and_then(Value::as_str) == Some("card_face") {
        front = Some(entry);
        back = list.iter().find(|f| js::truthy(Some(f)) && f.get("object").and_then(Value::as_str) == Some("card_face") && !strict_eq(f.get("name"), entry.get("name")));
    }
    let (front, back) = (front?, back?);
    if !js::truthy(Some(front)) || !js::truthy(Some(back)) {
        return None;
    }
    Some((face_part(front), face_part(back)))
}

/// `a === b` for JSON values (numbers by value; objects never equal unless the same value).
fn strict_eq(a: Option<&Value>, b: Option<&Value>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(Value::Number(x)), Some(Value::Number(y))) => js::number_value(x) == js::number_value(y),
        (Some(Value::Object(_)), _) | (_, Some(Value::Object(_))) | (Some(Value::Array(_)), _) | (_, Some(Value::Array(_))) => false,
        (Some(x), Some(y)) => x == y,
        _ => false,
    }
}

fn base_pt(c: &Value) -> String {
    if js::truthy(c.get("power")) && js::truthy(c.get("toughness")) {
        format!("{}/{}", tpl(c.get("power")), tpl(c.get("toughness")))
    } else {
        String::new()
    }
}

fn layout_is(c: &Value, l: &str) -> bool {
    c.get("layout").and_then(Value::as_str) == Some(l)
}

/// Level-up cards: level-up cost and the level sections (range, P/T, rules).
pub fn parse_leveler(c: &Value) -> Option<Value> {
    if !layout_is(c, "leveler") || !js::truthy(c.get("oracle_text")) {
        return None;
    }
    let oracle = tpl(c.get("oracle_text"));
    let lines: Vec<&str> = oracle.split('\n').collect();
    let head = re!(r"Level up (.+?) \((.+?)\)", "").exec(lines[0]);
    let cost = head.as_ref().map(|m| m.str(1)).unwrap_or_default();
    let reminder = head.as_ref().map(|m| m.str(2)).unwrap_or_default();
    let mut sections: Vec<(String, Vec<String>)> = vec![];
    for line in &lines[1..] {
        if let Some(m) = re!(r"^LEVEL (.+)$", "").exec(line) {
            sections.push((m.str(1), vec![]));
        } else if let Some(cur) = sections.last_mut() {
            if !js::trim(line).is_empty() {
                cur.1.push(line.to_string());
            }
        }
    }
    let levels: Vec<Value> = sections
        .iter()
        .map(|(range, ls)| {
            let pt_line = ls.iter().find(|l| re!(r"^\d+\/\d+$", "").test(js::trim(l)));
            let abilities: Vec<String> = match pt_line {
                Some(p) => ls.iter().filter(|l| js::trim(l) != js::trim(p)).cloned().collect(),
                None => ls.clone(),
            };
            json!({ "range": range, "pt": pt_line.map(|p| js::trim(p).to_string()).unwrap_or_default(), "abilities": abilities, "rulesText": abilities.join("\n") })
        })
        .collect();
    Some(json!({
        "layout": "leveler", "name": or_empty(c.get("name")), "type": or_empty(c.get("type_line")), "mana": or_empty(c.get("mana_cost")),
        "basePT": base_pt(c), "levelUpCost": cost, "levelUpText": format!("Level up {cost} {{i}}({reminder}){{/i}}"), "levels": levels,
    }))
}

fn rest_lines(oracle: &str) -> String {
    js::trim(&oracle.split('\n').skip(1).collect::<Vec<_>>().join("\n")).to_string()
}

/// Prototype cards: the prototype cost, P/T and reminder line, and the other rules.
pub fn parse_prototype(c: &Value) -> Option<Value> {
    if !layout_is(c, "prototype") || !js::truthy(c.get("oracle_text")) {
        return None;
    }
    let oracle = tpl(c.get("oracle_text"));
    let m = re!(r"^Prototype (.+?) — (\d+)\/(\d+) \((.+?)\)", "").exec(&oracle)?;
    Some(json!({
        "layout": "prototype", "name": or_empty(c.get("name")), "type": or_empty(c.get("type_line")), "mana": or_empty(c.get("mana_cost")),
        "basePT": base_pt(c), "rules": rest_lines(&oracle),
        "prototype": { "cost": m.str(1), "pt": format!("{}/{}", m.str(2), m.str(3)), "reminderText": format!("Prototype {} — {}/{} {{i}}({}){{/i}}", m.str(1), m.str(2), m.str(3), m.str(4)) },
    }))
}

/// Mutate cards: the mutate line and the other rules.
pub fn parse_mutate(c: &Value) -> Option<Value> {
    if !layout_is(c, "mutate") || !js::truthy(c.get("oracle_text")) {
        return None;
    }
    let oracle = tpl(c.get("oracle_text"));
    let m = re!(r"^Mutate (.+?) \((.+?)\)", "").exec(&oracle)?;
    Some(json!({
        "layout": "mutate", "name": or_empty(c.get("name")), "type": or_empty(c.get("type_line")), "mana": or_empty(c.get("mana_cost")),
        "basePT": base_pt(c), "rules": rest_lines(&oracle),
        "mutate": { "cost": m.str(1), "reminderText": format!("Mutate {} {{i}}({}){{/i}}", m.str(1), m.str(2)) },
    }))
}

/// Vanguard cards: rules, flavor and the hand / life modifiers.
pub fn parse_vanguard(c: &Value) -> Option<Value> {
    if !layout_is(c, "vanguard") || !js::truthy(c.get("oracle_text")) {
        return None;
    }
    Some(json!({
        "layout": "vanguard", "name": or_empty(c.get("name")), "type": or_empty(c.get("type_line")), "rules": or_empty(c.get("oracle_text")),
        "flavor": or_empty(c.get("flavor_text")), "handModifier": or_empty(c.get("hand_modifier")), "lifeModifier": or_empty(c.get("life_modifier")),
    }))
}

/// "Roll a d20" tables: "1—9 | text" lines become "{roll1—9} text". None when there is no roll.
pub fn roll_text(text: &str) -> Option<String> {
    if !text.to_lowercase().contains("roll a d20") {
        return None;
    }
    let mut out = text.to_string();
    let lines: Vec<&str> = text.split('\n').collect();
    for l in lines.iter().skip(1) {
        let line = js::trim(l);
        if let Some(m) = re!(r"^(\d+(?:—\d+)?)\s*\|\s*(.+)$", "").exec(line) {
            out = replace_first_str(&out, line, &format!("{{roll{}}} {}", m.str(1), m.str(2)));
        }
    }
    Some(out)
}

/// Station cards: text before the first STATION line, and the "N+ | text" abilities.
pub fn parse_station(oracle: &str) -> Option<(String, Vec<(String, String)>)> {
    if oracle.is_empty() || !oracle.contains("Station") {
        return None;
    }
    let first = re!(r"STATION \d+\+", "").split(oracle).into_iter().next().unwrap_or_default();
    let pre = re!(r"Station (\([^)]+\))", "g").replace(js::trim(&first), "Station {i}$1{/i}");
    let abilities = re!(r"(\d+\+)\s*\|\s*([^\n]+)", "g").exec_all(oracle).iter().map(|m| (m.str(1), js::trim(&m.str(2)).to_string())).collect();
    Some((pre, abilities))
}

/// Saga chapters: each distinct ability with the number of chapters it covers, in chapter order.
pub fn parse_saga_chapters(text: &str) -> Vec<(String, u32)> {
    let mut by_chapter: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    let body = re!(r"^\(.*?\)\s*", "").replace(text, "");
    for m in re!(r"([IVX, ]+)\s+—\s+([^]+?)(?=(?:\n[IVX, ]+\s+—|$))", "g").exec_all(&body) {
        let ability = js::trim(&m.str(2)).to_string();
        for ch in m.str(1).split(',') {
            by_chapter.insert(js::trim(ch).to_string(), ability.clone());
        }
    }
    let mut seen: Vec<(String, u32)> = vec![];
    for n in 1..=24 {
        let Some(ability) = by_chapter.get(&roman_numeral(n)) else { continue };
        if ability.is_empty() {
            continue;
        }
        match seen.iter_mut().find(|(a, _)| a == ability) {
            Some(e) => e.1 += 1,
            None => seen.push((ability.clone(), 1)),
        }
    }
    seen
}

/// The reminder paragraph that opens a saga's text, or None.
pub fn saga_reminder(text: &str) -> Option<String> {
    re!(r"^\([^)]*\)", "").exec(text).map(|m| m.str(0))
}

/// Class levels: (cost "{G}:" or "", ability) per level; the opening reminder joins level 1.
pub fn parse_class_levels(text: &str) -> Vec<(String, String)> {
    let mut lines: Vec<&str> = text.split('\n').collect();
    let reminder = if !lines[0].is_empty() && lines[0].starts_with('(') { lines.remove(0).to_string() } else { String::new() };
    let mut out: Vec<(String, String)> = vec![];
    let mut i = 0;
    while i < lines.len() {
        let line = js::trim(lines[i]);
        if let Some(m) = re!(r"^(\{.*?\}):\s*Level \d+", "").exec(line) {
            out.push((format!("{}:", m.str(1)), lines.get(i + 1).map(|l| js::trim(l).to_string()).unwrap_or_default()));
            i += 1;
        } else if out.is_empty() {
            out.push((String::new(), line.to_string()));
        }
        i += 1;
    }
    if !reminder.is_empty() && !out.is_empty() {
        out[0].1 = format!("{reminder}{{lns}}{{bar}}{{lns}}{}", out[0].1);
    }
    out
}

// ---------------------------------------------------------------------------- text import

const ITALIC_EXEMPT: &[&str] = &[
    "Boast", "Cycling", "Visit", "Prize", "I", "II", "III", "IV", "I, II", "II, III", "III, IV", "I, II, III", "II, III, IV", "I, II, III, IV", "• Khans", "• Dragons", "• Mirran", "• Phyrexian", "Prototype", "Companion", "To solve", "Solved",
];
const MULTI_FACE_LAYOUTS: &[&str] = &["flip", "modal_dfc", "transform", "split", "adventure", "omen", "prepare"];
const MULTI_FACE_VERSIONS: &[&str] = &["flip", "split", "fuse", "aftermath", "adventure", "omen", "room", "battle", "transform", "modal", "prepare"];
const UNIQUE_LAYOUTS: &[&str] = &["leveler", "prototype", "mutate", "vanguard"];
const OLD_COMPANION: &str = "(If this card is your chosen companion, you may put it into your hand from outside the game for {3} any time you could cast a sorcery.)";
const NEW_COMPANION: &str = "(If this card is your chosen companion, you may put it into your hand from outside the game for {3} as a sorcery.)";

fn keywords_has(entry: &Value, k: &str) -> bool {
    entry.get("keywords").and_then(Value::as_array).is_some_and(|a| a.iter().any(|x| x.as_str() == Some(k)))
}

/// Rules text as the importer writes it: italic reminders and ability words, symbols, bullets.
pub fn import_rules_text(entry: &Value) -> String {
    let mut rules = String::new();
    if js::truthy(entry.get("oracle_text")) {
        let oracle = tpl(entry.get("oracle_text"));
        let spree = keywords_has(entry, "Spree");
        let source = roll_text(&oracle).filter(|s| !s.is_empty()).unwrap_or(oracle);
        rules = re!(r#"(?:\((?:.*?)\)|[^"\n]+(?= — ))"#, "g").replace_fn(&source, |m| {
            let a = m.str(0);
            if ITALIC_EXEMPT.contains(&a.as_str()) || (spree && a.starts_with('+')) {
                a
            } else {
                format!("{{i}}{a}{{/i}}")
            }
        });
        let cleave = rules.to_lowercase().contains("cleave") || keywords_has(entry, "Cleave");
        if !cleave {
            rules = re!(r"\[([+\-−]\d+|0)\]", "g").replace_fn(&rules, |m| {
                let n = m.str(1);
                format!("{{{}}}", minus_to_hyphen(if n == "0" { "+0" } else { &n }))
            });
        }
    }
    let r = curly_quotes(&rules).replace("{Q}", "{untap}").replace("{∞}", "{inf}").replace("• ", "• {indent}");
    replace_first(&r, OLD_COMPANION, NEW_COMPANION)
}

/// Flavor text as the importer writes it: *..* to italics, straight quotes to curly pairs.
pub fn import_flavor_text(flavor: &str) -> String {
    let mut f = flavor.to_string();
    let mut n = 1;
    while f.contains('*') || f.contains('"') {
        let opening = n % 2 == 1;
        f = replace_first(&f, "*", if opening { "{/i}" } else { "{i}" });
        f = replace_first(&f, "\"", if opening { "“" } else { "”" });
        n += 1;
    }
    curly_quotes(&replace_first(&f, "\n", "{lns}"))
}

// ---------------------------------------------------------------------------- text boxes

fn tb<'a>(card: &'a Obj, k: &str) -> Option<&'a Value> {
    card.get("text").and_then(|t| t.get(k))
}
fn has(card: &Obj, k: &str) -> bool {
    js::truthy(tb(card, k))
}
fn tb_text<'a>(card: &'a Obj, k: &str) -> Option<&'a Value> {
    tb(card, k).and_then(|b| b.get("text"))
}
/// `T[k].text = v` when the box exists (the editor's `set`).
fn set(card: &mut Obj, k: &str, v: Value) {
    if let Some(Value::Object(b)) = card.get_mut("text").and_then(|t| t.get_mut(k)) {
        b.insert("text".into(), v);
    }
}
fn set_s(card: &mut Obj, k: &str, v: String) {
    set(card, k, Value::String(v));
}
fn set_jv(card: &mut Obj, k: &str, v: Jv) {
    if let Some(Value::Object(b)) = card.get_mut("text").and_then(|t| t.get_mut(k)) {
        js::set(b, "text", v);
    }
}
/// `T[k].text += s`.
fn append(card: &mut Obj, k: &str, s: &str) {
    let cur = Jv::of(tb_text(card, k));
    set_jv(card, k, cur.add(&Jv::Val(Value::String(s.to_string()))));
}

/// Options of [`apply_scryfall_text`] and [`card_from_scryfall`] (the JS option names).
#[derive(Debug, Clone, Default)]
pub struct ImportOptions(pub Map<String, Value>);

impl ImportOptions {
    fn get(&self, k: &str) -> Option<&Value> {
        self.0.get(k)
    }
}

/// What [`apply_scryfall_text`] gives back.
#[derive(Debug, Clone)]
pub struct TextImport {
    pub card: Value,
    pub entry: Option<Value>,
    pub art: Option<Value>,
    pub artist: Option<Value>,
    pub set_symbol: Option<Value>,
    pub collector: Option<Value>,
    pub stopped: Option<String>,
}

impl TextImport {
    pub fn to_value(&self) -> Value {
        json!({
            "card": self.card, "entry": self.entry.clone().unwrap_or(Value::Null), "art": self.art.clone().unwrap_or(Value::Null),
            "artist": self.artist.clone().unwrap_or(Value::Null), "setSymbol": self.set_symbol.clone().unwrap_or(Value::Null),
            "collector": self.collector.clone().unwrap_or(Value::Null), "stopped": self.stopped.clone().map(Value::String).unwrap_or(Value::Null),
        })
    }
}

/// A JS array index from a value (`list[v]`): a whole number or its canonical text.
pub fn index_value(v: Option<&Value>) -> Option<usize> {
    let f = match v {
        Some(Value::Number(n)) => js::number_value(n),
        Some(Value::String(s)) if js::is_index_key(s) => s.parse::<f64>().ok()?,
        _ => return None,
    };
    if f >= 0.0 && f.fract() == 0.0 && f < 1e15 {
        Some(f as usize)
    } else {
        None
    }
}

/// Fills a card's text boxes (and planeswalker / saga / class / station data) from one entry of
/// an import list, the way the editor's import does. The input card is not changed.
pub fn apply_scryfall_text(card0: &Value, list: &[Value], index: Option<usize>, o: &ImportOptions) -> TextImport {
    let mut card: Obj = match card0 {
        Value::Object(m) => m.clone(),
        _ => Obj::new(),
    };
    let index = index.unwrap_or_else(|| first_import_index(list));
    let finish = |card: Obj, entry: Option<Value>, stopped: &str| TextImport { card: Value::Object(card), entry, art: None, artist: None, set_symbol: None, collector: None, stopped: Some(stopped.into()) };
    let Some(src) = list.get(index).filter(|v| js::truthy(Some(v))) else {
        return finish(card, None, "nothing to import");
    };
    let mut c = src.clone();
    let version = js::str_or(card.get("version"), "");
    if !matches!(card.get("text"), Some(Value::Object(_))) {
        card.insert("text".into(), Value::Object(Obj::new()));
    }

    if c.get("set").and_then(Value::as_str) == Some("plst") {
        if let Some(Value::String(num)) = c.get("collector_number").cloned() {
            let parts: Vec<&str> = num.split('-').collect();
            let m = c.as_object_mut().unwrap();
            m.insert("set".into(), Value::String(parts[0].to_string()));
            assign(m, "collector_number", parts.get(1).map(|p| Value::String(p.to_string())));
        }
    }

    // Clear every box except the vanguard side labels; fuse / room cards keep their reminder.
    let fuse_or_room = version == "fuse" || version == "room";
    let saved_reminder = if fuse_or_room && has(&card, "reminder") { Jv::of(tb_text(&card, "reminder")) } else { Jv::Val(json!("")) };
    let mut keep_sides: Vec<(&str, Value)> = vec![];
    for k in ["left", "right"] {
        if has(&card, k) && js::truthy(tb_text(&card, k)) {
            keep_sides.push((k, tb_text(&card, k).unwrap().clone()));
        }
    }
    let keys = js::keys(card["text"].as_object().unwrap());
    for k in &keys {
        if has(&card, k) {
            set_s(&mut card, k, String::new());
        }
    }
    for (k, v) in keep_sides {
        set(&mut card, k, v);
    }
    let oracle = if js::truthy(c.get("oracle_text")) { Some(tpl(c.get("oracle_text"))) } else { None };
    let reminder_in_text = oracle.as_ref().and_then(|t| re!(r"\([^)]+\)", "").exec(t)).map(|m| m.str(0)).unwrap_or_default();
    if has(&card, "reminder") && fuse_or_room {
        let v = if !reminder_in_text.is_empty() { Jv::Val(Value::String(reminder_in_text.clone())) } else { saved_reminder };
        set_jv(&mut card, "reminder", v);
    }

    let lang = if js::loose_eq_str(c.get("lang"), "ph") { "{fontphyrexian}" } else { "" };
    let low_version = version.to_lowercase();
    let art = c.get("image_uris").filter(|v| js::truthy(Some(v))).and_then(|u| u.get("art_crop")).cloned();
    let layout = c.get("layout").and_then(Value::as_str).unwrap_or("\u{0}").to_string();
    let cat = |a: &str, v: &Value| format!("{a}{}", js::to_string(Some(v)));

    if MULTI_FACE_LAYOUTS.contains(&layout.as_str()) && MULTI_FACE_VERSIONS.iter().any(|k| low_version.contains(k)) {
        let Some((front, back)) = multi_faced_parts(&c, list) else {
            return finish(card, Some(c), "could not find both faces");
        };
        if has(&card, "title") && has(&card, "mana") {
            set_s(&mut card, "title", cat(lang, &front.name));
            set_s(&mut card, "type", cat(lang, &front.ty));
            set_s(&mut card, "rules", cat(lang, &front.rules));
            if js::truthy(Some(&front.flavor)) && has(&card, "rules") {
                append(&mut card, "rules", &format!("{{flavor}}{}", curly_quotes(&replace_first(&tpl(Some(&front.flavor)), "\n", "{lns}"))));
            }
            set(&mut card, "mana", or_empty(Some(&front.mana)));
            if version == "battle" {
                set(&mut card, "defense", or_empty(Some(&front.defense)));
            } else {
                set_s(&mut card, "pt", front.pt.clone());
            }
        }
        if layout == "modal_dfc" && has(&card, "flipsideType") && has(&card, "flipSideReminder") {
            set_s(&mut card, "flipsideType", cat(lang, &back.ty));
            set_s(&mut card, "flipSideReminder", cat(lang, &back.rules));
        } else if has(&card, "title2") && has(&card, "mana2") {
            set_s(&mut card, "title2", cat(lang, &back.name));
            if !s_or(c.get("type_line")).to_lowercase().contains("room") {
                set_s(&mut card, "type2", cat(lang, &back.ty));
            }
            set_s(&mut card, "rules2", cat(lang, &back.rules));
            if js::truthy(Some(&back.flavor)) && has(&card, "rules2") {
                append(&mut card, "rules2", &format!("{{flavor}}{}", curly_quotes(&replace_first(&tpl(Some(&back.flavor)), "\n", "{lns}"))));
            }
            set(&mut card, "mana2", or_empty(Some(&back.mana)));
            set_s(&mut card, "pt2", back.pt.clone());
        }
        let transform = version.contains("transform") || version.contains("Transform");
        if (version == "battle" || transform) && has(&card, "pt2") {
            set_s(&mut card, "pt2", back.pt.clone());
        }
        if transform && has(&card, "reminder") && !back.pt.is_empty() {
            set_s(&mut card, "reminder", back.pt.clone());
        }
    } else if UNIQUE_LAYOUTS.contains(&layout.as_str()) && UNIQUE_LAYOUTS.contains(&version.as_str()) {
        let u = match layout.as_str() {
            "leveler" => parse_leveler(&c),
            "prototype" => parse_prototype(&c),
            "mutate" => parse_mutate(&c),
            _ => parse_vanguard(&c),
        };
        let Some(u) = u else {
            return finish(card, Some(c), &format!("could not read the {layout} text"));
        };
        if has(&card, "title") {
            set_s(&mut card, "title", cat(lang, &u["name"]));
            set_s(&mut card, "type", cat(lang, &u["type"]));
            // (Vanguard has neither: JS writes undefined in place, and the general pass below
            // always writes both boxes again, so leaving them as they are gives the same card.)
            if let Some(v) = u.get("mana") {
                set(&mut card, "mana", v.clone());
            }
            if let Some(v) = u.get("basePT") {
                set(&mut card, "pt", v.clone());
            }
            match layout.as_str() {
                "leveler" => {
                    set_s(&mut card, "levelup", cat(lang, &u["levelUpText"]));
                    let fs = js::num_to_string(h_px(&card, 0.0162));
                    let level_box = |r: &Value| format!("LEVEL\n{{fontsize{fs}}}{}", tpl(Some(r)));
                    let levels = u["levels"].as_array().unwrap();
                    if let Some(l) = levels.first() {
                        set_s(&mut card, "level2", level_box(&l["range"]));
                        set_s(&mut card, "rules2", cat(lang, &l["rulesText"]));
                        set(&mut card, "pt2", l["pt"].clone());
                    }
                    if let Some(l) = levels.get(1) {
                        set_s(&mut card, "level3", level_box(&l["range"]));
                        set_s(&mut card, "rules3", cat(lang, &l["rulesText"]));
                        set(&mut card, "pt3", l["pt"].clone());
                    }
                }
                "prototype" => {
                    set_s(&mut card, "rules2", cat(lang, &u["rules"]));
                    set_s(&mut card, "prototype", cat(lang, &u["prototype"]["reminderText"]));
                    set(&mut card, "mana2", u["prototype"]["cost"].clone());
                    set(&mut card, "pt2", u["prototype"]["pt"].clone());
                }
                "mutate" => {
                    set_s(&mut card, "rules2", cat(lang, &u["rules"]));
                    set_s(&mut card, "mutate", cat(lang, &u["mutate"]["reminderText"]));
                }
                _ => {
                    set_s(&mut card, "ability", cat(lang, &u["rules"]));
                    set_s(&mut card, "flavor", cat(lang, &u["flavor"]));
                    set(&mut card, "leftval", u["handModifier"].clone());
                    set(&mut card, "rightval", u["lifeModifier"].clone());
                }
            }
        }
    } else if oracle.as_ref().is_some_and(|t| t.contains("Station")) && version.contains("station") {
        import_station(&mut card, &c, lang);
    }

    // ------------------------------------------------ general pass (every card)
    let mut name = js::to_string(Some(&or(c.get("printed_name"), or_empty(c.get("name")))));
    if name.starts_with("A-") {
        name = replace_first(&name, "A-", "{alchemy}");
    }
    if has(&card, "title") {
        if version == "wanted" && has(&card, "subtitle") {
            match name.find(", ").filter(|&i| i > 0) {
                Some(comma) => {
                    set_s(&mut card, "subtitle", format!("{lang}{}", curly_quotes(&name[comma + 2..])));
                    set_s(&mut card, "title", format!("{lang}{}", curly_quotes(&name[..comma + 1])));
                }
                None => {
                    set_s(&mut card, "title", format!("{lang}{}", curly_quotes(&name)));
                    set_s(&mut card, "subtitle", String::new());
                }
            }
        } else {
            set_s(&mut card, "title", format!("{lang}{}", curly_quotes(&name)));
        }
    }
    set(&mut card, "nickname", or_empty(c.get("flavor_name")));
    set(&mut card, "mana", or_empty(c.get("mana_cost")));
    if has(&card, "type") {
        set_s(&mut card, "type", format!("{lang}{}", tpl(c.get("type_line"))));
    }

    let rules = import_rules_text(&c);
    let type_low = s_or(c.get("type_line")).to_lowercase();
    if has(&card, "rules") {
        if version == "pokemon" {
            import_pokemon_rules(&mut card, &c, lang, &rules, &type_low);
        } else {
            set_s(&mut card, "rules", format!("{lang}{rules}"));
        }
        if js::truthy(c.get("flavor_text")) {
            let flavor = import_flavor_text(&tpl(c.get("flavor_text")));
            append(&mut card, "rules", "{flavor}");
            if version == "pokemon" && !type_low.contains("creature") {
                let cur = if has(&card, "rulesnoncreature") { Jv::of(tb_text(&card, "rulesnoncreature")) } else { Jv::Val(json!("")) };
                set_jv(&mut card, "rulesnoncreature", cur.add(&Jv::Val(Value::String(flavor))));
            } else {
                append(&mut card, "rules", &flavor);
            }
        }
    } else if has(&card, "case") {
        set_s(&mut card, "case", format!("{lang}{}", re!(r"(\r\n|\r|\n)", "g").replace(&rules, "//{bar}//")));
    }

    if has(&card, "pt") {
        if version == "invocation" {
            set_s(&mut card, "pt", format!("{}\n{}", tpl(c.get("power")), tpl(c.get("toughness"))));
        } else if version == "pokemon" {
            set_s(&mut card, "middleStat", format!("{{{}}}", s_or(c.get("power"))));
            set_s(&mut card, "pt", format!("{{{}}}", s_or(c.get("toughness"))));
            if has(&card, "middleStat") && js::loose_eq_str(tb_text(&card, "middleStat"), "{}") {
                set_s(&mut card, "middleStat", String::new());
            }
        } else {
            set_s(&mut card, "pt", format!("{}/{}", tpl(c.get("power")), tpl(c.get("toughness"))));
        }
        let pt = tb_text(&card, "pt");
        if js::loose_eq_str(pt, "undefined/undefined") || js::loose_eq_str(pt, "undefined\nundefined") || js::loose_eq_str(pt, "{}") {
            set_s(&mut card, "pt", String::new());
        }
    }

    if version.contains("planeswalker") {
        import_planeswalker(&mut card, &c);
    } else if version.contains("saga") {
        import_saga(&mut card, &c);
    } else if low_version.contains("class") && !version.contains("classicshifted") {
        import_class(&mut card, &c);
    } else if version.contains("battle") {
        set(&mut card, "defense", or_empty(c.get("defense")));
    }

    let keys = js::keys(card["text"].as_object().unwrap());
    for k in &keys {
        if let Some(Value::Object(b)) = card.get_mut("text").and_then(|t| t.get_mut(k)) {
            b.insert("fontSize".into(), js::int(0));
        }
    }
    let sel_i = index_value(o.get("selectedTextIndex")).or(if js::truthy(o.get("selectedTextIndex")) { None } else { Some(0) });
    if let Some(sel) = sel_i.and_then(|i| keys.get(i)) {
        if let Some(Value::String(t)) = tb_text(&card, sel) {
            let q = curly_quotes(t);
            set_s(&mut card, sel, q);
        }
    }

    let collector = if js::truthy(o.get("importCollectorInfo")) {
        let first_rarity = match c.get("rarity") {
            Some(Value::String(s)) => s.chars().next().map(String::from).unwrap_or_default(),
            Some(Value::Array(a)) => js::str_or(a.first(), ""),
            _ => String::new(),
        };
        Some(json!({
            "infoNumber": or_empty(c.get("collector_number")),
            "infoRarity": first_rarity.to_uppercase(),
            "infoSet": s_or(c.get("set")).to_uppercase(),
            "infoLanguage": s_or(c.get("lang")).to_uppercase(),
        }))
    } else {
        None
    };
    let code = if js::truthy(o.get("lockSetSymbolCode")) { o.get("setSymbolCode").cloned() } else { c.get("set").cloned() };
    let rarity: String = s_or(c.get("rarity")).chars().take(1).collect();
    let mut sym = Obj::new();
    if let Some(cd) = &code {
        sym.insert("code".into(), cd.clone());
    }
    sym.insert("rarity".into(), Value::String(rarity.clone()));
    sym.insert("path".into(), Value::String(set_symbol_path(code.as_ref(), Some(&Value::String(rarity)))));
    TextImport {
        card: Value::Object(card),
        art: art.filter(|a| js::truthy(Some(a))),
        artist: c.get("artist").filter(|a| js::truthy(Some(a))).cloned(),
        entry: Some(c),
        set_symbol: Some(Value::Object(sym)),
        collector,
        stopped: None,
    }
}

fn import_pokemon_rules(card: &mut Obj, c: &Value, lang: &str, rules: &str, type_low: &str) {
    if type_low.contains("creature") {
        set_s(card, "rules", format!("{lang}{rules}"));
        set_s(card, "rulesnoncreature", String::new());
        set_s(card, "middleStatTitle", "power".into());
        set_s(card, "rightStatTitle", "toughness".into());
    } else if type_low.contains("planeswalker") || type_low.contains("battle") {
        set_s(card, "rules", format!("{lang}{rules}"));
        set_s(card, "rulesnoncreature", String::new());
        // (Only "{" + the value: the closing brace is kept only when there is no value, as in the editor.)
        let pw = type_low.contains("planeswalker");
        let value = if pw { c.get("loyalty") } else { c.get("defense") };
        set_s(card, "pt", format!("{{{}", js::str_or(value, "}")));
        set_s(card, "middleStatTitle", String::new());
        set_s(card, "rightStatTitle", if pw { "loyalty".into() } else { "defense".into() });
    } else {
        set_s(card, "rulesnoncreature", format!("{lang}{rules}"));
        set_s(card, "rules", String::new());
        set_s(card, "middleStatTitle", String::new());
        set_s(card, "rightStatTitle", String::new());
    }
}

fn import_planeswalker(card: &mut Obj, c: &Value) {
    if has(card, "loyalty") {
        set(card, "loyalty", or_empty(c.get("loyalty")));
    }
    let mut lines: Vec<String> = s_or(c.get("oracle_text"))
        .split('\n')
        .map(|l| re!(r"\[([+\-−]\d+)\]", "g").replace_fn(l, |m| format!("{{{}}}", minus_to_hyphen(&m.str(1)))))
        .collect();
    while lines.len() > 4 {
        let last = lines.pop().unwrap();
        let n = lines.len();
        lines[n - 1] = format!("{}\n{}", lines[n - 1], last);
    }
    let mut inputs = planeswalker_inputs(card);
    let tall = js::loose_eq_str(card.get("version"), "planeswalkerTall") || js::loose_eq_str(card.get("version"), "planeswalkerCompleated");
    for i in 0..4 {
        let key = format!("ability{i}");
        match lines.get(i).filter(|l| !l.is_empty()) {
            Some(line) => {
                let (mut cost, mut text) = match line.find(": ") {
                    None => (String::new(), line.clone()),
                    Some(at) => (line[..at].to_string(), line[at + 2..].to_string()),
                };
                if text.is_empty() {
                    text = cost;
                    cost = String::new();
                }
                if has(card, &key) {
                    set_s(card, &key, italicize_first_reminder(&text));
                }
                inputs.heights[i] = js::round(h_px(card, if tall { 0.3572 } else { 0.2915 }) / lines.len() as f64);
                inputs.costs[i] = Jv::Val(Value::String(minus_to_hyphen(&cost)));
            }
            None => {
                if has(card, &key) {
                    set_s(card, &key, String::new());
                }
                inputs.heights[i] = 0.0;
            }
        }
    }
    apply_planeswalker_inputs(card, &inputs);
}

fn import_saga(card: &mut Obj, c: &Value) {
    if has(card, "rules2") {
        let mut parts: Vec<String> = vec![];
        if js::truthy(c.get("flavor_text")) {
            parts.push(tpl(c.get("flavor_text")));
        }
        match c.get("keywords") {
            Some(Value::Array(a)) => parts.extend(a.iter().filter(|k| js::truthy(Some(k))).map(|k| js::to_string(Some(k)))),
            // (A string spreads into its characters.)
            Some(Value::String(s)) => parts.extend(s.chars().map(String::from)),
            _ => {}
        }
        set_s(card, "rules2", parts.join("\n"));
    }
    let oracle = s_or(c.get("oracle_text"));
    let chapters = parse_saga_chapters(&oracle);
    for (i, (ability, _)) in chapters.iter().enumerate() {
        let k = format!("ability{i}");
        if has(card, &k) {
            set_s(card, &k, italicize_first_reminder(ability));
        }
    }
    if has(card, "reminder") {
        set_s(card, "reminder", format!("{{i}}{}{{/i}}", saga_reminder(&oracle).unwrap_or_else(|| "null".into())));
    }
    let mut steps: Vec<Value> = chapters.iter().map(|(_, s)| js::int(*s as i64)).collect();
    while steps.len() < 4 {
        steps.push(js::int(0));
    }
    let mut saga = match card.get("saga") {
        Some(Value::Object(m)) => m.clone(),
        _ => Obj::new(),
    };
    saga.insert("abilities".into(), Value::Array(steps));
    saga.insert("count".into(), js::int(chapters.len() as i64));
    card.insert("saga".into(), Value::Object(saga));
    size_saga_chapters(card);
}

fn import_class(card: &mut Obj, c: &Value) {
    if has(card, "flavor") {
        set(card, "flavor", or_empty(c.get("flavor_text")));
    }
    let levels = parse_class_levels(&s_or(c.get("oracle_text")));
    for (i, (cost, ability)) in levels.iter().enumerate() {
        let (a, b, cc) = (format!("level{i}a"), format!("level{i}b"), format!("level{i}c"));
        if !cost.is_empty() && has(card, &a) {
            set_s(card, &a, minus_to_hyphen(cost));
        }
        if i != 0 && has(card, &b) {
            set_s(card, &b, format!("Level {}", i + 1));
        }
        if has(card, &cc) {
            set_s(card, &cc, italicize_first_reminder(ability));
        }
    }
    let mut costs: Vec<Value> = levels.iter().map(|(c, _)| Value::String(c.clone())).collect();
    while costs.len() < 4 {
        costs.push(json!(""));
    }
    let mut class = match card.get("class") {
        Some(Value::Object(m)) => m.clone(),
        _ => Obj::new(),
    };
    class.insert("abilities".into(), Value::Array(costs));
    class.insert("count".into(), js::int(levels.len() as i64));
    card.insert("class".into(), Value::Object(class));
}

fn set_index(arr: &mut Vec<Value>, i: usize, v: Value) {
    while arr.len() < i {
        arr.push(Value::Null);
    }
    if i < arr.len() {
        arr[i] = v;
    } else {
        arr.push(v);
    }
}

fn import_station(card: &mut Obj, c: &Value, lang: &str) {
    for k in ["ability0", "ability1", "ability2"] {
        if has(card, k) {
            set_s(card, k, String::new());
        }
    }
    let station_truthy = js::truthy(card.get("station"));
    if station_truthy {
        if let Some(Value::Array(b)) = card.get_mut("station").and_then(|s| s.get_mut("badgeValues")) {
            set_index(b, 1, json!(""));
            set_index(b, 2, json!(""));
        }
    }
    let data = parse_station(&s_or(c.get("oracle_text")));
    let name = re!(r"^A-", "").replace(&js::to_string(Some(&or(c.get("printed_name"), or_empty(c.get("name"))))), "{alchemy}");
    let pt = if js::truthy(c.get("power")) && js::truthy(c.get("toughness")) { format!("{}/{}", tpl(c.get("power")), tpl(c.get("toughness"))) } else { String::new() };
    let fields = [("title", curly_quotes(&name)), ("type", tpl(c.get("type_line"))), ("mana", s_or(c.get("mana_cost"))), ("pt", pt)];
    for (k, v) in fields {
        if has(card, k) {
            set_s(card, k, format!("{lang}{v}"));
        }
    }
    let Some((pre_text, ab)) = data else { return };
    let mut pre = String::new();
    let mut reminder = String::new();
    if !pre_text.is_empty() {
        match re!(r"(.*?)(Station \{i\}\([^)]+\)\{\/i\}|Station \([^)]+\))", "s").exec(&pre_text) {
            Some(m) => {
                pre = js::trim(&m.str(1)).to_string();
                let r = m.str(2);
                reminder = if r.contains("{i}") { r } else { re!(r"Station (\([^)]+\))", "").replace(&r, "Station {i}$1{/i}") };
            }
            None => pre = js::trim(&pre_text).to_string(),
        }
    }
    let n = ab.len();
    let (texts, badges): ([Option<String>; 3], [Option<String>; 2]) = match n {
        1 => ([Some(pre.clone()), Some(reminder.clone()), Some(ab[0].1.clone())], [None, Some(ab[0].0.clone())]),
        2 => {
            let first = if !pre.is_empty() { format!("{pre}{}", if !reminder.is_empty() { format!("\n{reminder}") } else { String::new() }) } else { reminder.clone() };
            ([Some(first), Some(ab[0].1.clone()), Some(ab[1].1.clone())], [Some(ab[0].0.clone()), Some(ab[1].0.clone())])
        }
        _ => return,
    };
    for (i, t) in texts.iter().enumerate() {
        let k = format!("ability{i}");
        if let Some(t) = t.as_ref().filter(|t| !t.is_empty()) {
            if has(card, &k) {
                set_s(card, &k, format!("{lang}{t}"));
            }
        }
    }
    if !station_truthy {
        return;
    }
    let version = card.get("version").cloned();
    let Some(Value::Object(st)) = card.get_mut("station") else { return };
    st.insert("disableFirstAbility".into(), Value::Bool(n == 1));
    let settings = st.get("importSettings").cloned();
    if n == 1 && pre.is_empty() && js::truthy(settings.as_ref()) && js::truthy(settings.as_ref().and_then(|s| s.get("singleAbility"))) {
        let settings = settings.unwrap();
        let vkey = js::to_string(version.as_ref());
        let over = settings.get("versionOverrides").filter(|v| js::truthy(Some(v))).and_then(|v| v.get(&vkey));
        let s = if js::truthy(over) { over.unwrap().clone() } else { settings["singleAbility"].clone() };
        let sq1 = st.get_mut("squares").filter(|v| js::truthy(Some(v))).and_then(|v| v.as_array_mut()).and_then(|a| a.get_mut(1));
        if let Some(Value::Object(sq)) = sq1 {
            js::set(sq, "y", Jv::of(s.get("yOffset")).add(&Jv::Num(76.0)));
            js::set(sq, "height", Jv::of(s.get("height1")));
        }
    }
    if let Some(Value::Array(b)) = st.get_mut("badgeValues") {
        for (i, badge) in badges.iter().enumerate() {
            if let Some(bv) = badge.as_ref().filter(|b| !b.is_empty()) {
                set_index(b, i + 1, Value::String(bv.clone()));
            }
        }
    }
}

// ---------------------------------------------------------------------------- whole import

/// A new, empty card, as the editor starts with.
pub fn new_card() -> Value {
    json!({
        "width": 2010, "height": 2814, "marginX": 0, "marginY": 0, "frames": [],
        "artSource": "/img/blank.png", "artX": 0, "artY": 0, "artZoom": 1, "artRotate": 0,
        "setSymbolSource": "/img/blank.png", "setSymbolX": 0, "setSymbolY": 0, "setSymbolZoom": 1,
        "watermarkSource": "/img/blank.png", "watermarkX": 0, "watermarkY": 0, "watermarkZoom": 1,
        "watermarkLeft": "none", "watermarkRight": "none", "watermarkOpacity": 0.4, "version": "", "manaSymbols": [],
    })
}

/// Imports a Scryfall card (or an already built import list) into a card object, with
/// auto-frame, the way the editor does. Returns `{ card, entry, needsFit, replacementMasks, notes }`.
///
/// Loading the style's frame version needs the frame catalog, which lives in the JS engine: when
/// `o.catalog` is given, this returns Err("catalog") and the caller uses the JS import instead.
pub fn card_from_scryfall(input: &Value, o: &ImportOptions) -> Result<Value, String> {
    let list: Vec<Value> = match input {
        Value::Array(a) => a.clone(),
        other => scryfall_faces(other),
    };
    let index = match o.get("index") {
        None | Some(Value::Null) => first_import_index(&list),
        v => index_value(v).unwrap_or(usize::MAX),
    };
    let mut card = match o.get("card") {
        Some(v @ Value::Object(_)) => v.clone(),
        _ => new_card(),
    };
    if !js::truthy(card.get("text")) {
        card.as_object_mut().unwrap().insert("text".into(), json!({}));
    }
    let style = match o.get("style") {
        Some(v) => js::to_string(Some(v)),
        None => match card.get("sfAutoFrame") {
            None | Some(Value::Null) => "false".into(),
            v => js::to_string(v),
        },
    };
    let cfg = frame_style_config(&style);
    let cfg_id = cfg.get("id").and_then(Value::as_str).map(String::from);
    if cfg_id.is_some() && js::truthy(o.get("catalog")) && o.get("loadVersion") != Some(&Value::Bool(false)) {
        return Err("catalog".into());
    }
    let mut notes: Vec<Value> = vec![];
    let mut needs_fit: Vec<&str> = vec![];
    if let Some(id) = &cfg_id {
        card.as_object_mut().unwrap().insert("sfAutoFrame".into(), Value::String(id.clone()));
    }
    let t = apply_scryfall_text(&card, &list, Some(index), o);
    let mut card = t.card.clone();
    if let Some(s) = &t.stopped {
        notes.push(Value::String(s.clone()));
    }
    if let (Some(id), None) = (&cfg_id, &t.stopped) {
        let opts = AutoFrameOptions { always_nyx: o.get("alwaysNyx") != Some(&Value::Bool(false)), spellforge: o.get("spellforge") != Some(&Value::Bool(false)) };
        if let Some(next) = auto_frame_card(&card, Some(id), opts) {
            card = next;
        }
    }
    if t.stopped.is_none() {
        let m = card.as_object_mut().unwrap();
        let art = if js::truthy(o.get("art")) { o.get("art").cloned() } else { t.art.clone() };
        if let Some(a) = art.filter(|a| js::truthy(Some(a))) {
            m.insert("artSource".into(), a);
            needs_fit.push("art");
        }
        if let Some(a) = &t.artist {
            m.insert("infoArtist".into(), a.clone());
        }
        if let (Some(sym), false) = (&t.set_symbol, js::truthy(o.get("lockSetSymbolURL"))) {
            m.insert("setSymbolSource".into(), sym["path"].clone());
            needs_fit.push("setSymbol");
        }
        if let Some(Value::Object(col)) = &t.collector {
            for (k, v) in col {
                m.insert(k.clone(), v.clone());
            }
        }
    }
    Ok(json!({ "card": card, "entry": t.entry.unwrap_or(Value::Null), "needsFit": needs_fit, "replacementMasks": null, "notes": notes }))
}

/// Imports a Spellforge card spec: through the Scryfall import, then the spec's art, artist and
/// collector fields.
pub fn card_from_spec(spec: &Value, o: &ImportOptions) -> Result<Value, String> {
    let empty = json!({});
    let s = if js::truthy(Some(spec)) { spec } else { &empty };
    let mut opts = o.clone();
    let art = if js::truthy(s.get("art")) { s.get("art").cloned() } else { o.get("art").cloned() };
    match art {
        Some(a) => {
            opts.0.insert("art".into(), a);
        }
        None => {
            opts.0.shift_remove("art");
        }
    }
    let mut r = card_from_scryfall(&Value::Array(vec![spec_to_scryfall(s)]), &opts)?;
    let card = r.get_mut("card").and_then(Value::as_object_mut).unwrap();
    if js::truthy(s.get("artist")) {
        card.insert("infoArtist".into(), s["artist"].clone());
    }
    let mut put = |k: &str, v: Value| {
        if !v.is_null() && v != json!("") {
            card.insert(k.into(), v);
        }
    };
    put("infoNumber", s.get("collectorNumber").cloned().unwrap_or(Value::Null));
    let up_first = |v: Option<&Value>| if js::truthy(v) { js::to_string(v).chars().next().map(|c| c.to_uppercase().collect::<String>()).unwrap_or_default() } else { String::new() };
    put("infoRarity", Value::String(up_first(s.get("rarity"))));
    let up = |v: Option<&Value>| if js::truthy(v) { js::to_string(v).to_uppercase() } else { String::new() };
    put("infoSet", Value::String(up(s.get("setCode"))));
    put("infoLanguage", Value::String(up(s.get("language"))));
    Ok(r)
}

/// Multi-faced parts as a JSON value (for the bindings).
pub fn multi_faced_parts_value(entry: &Value, list: &[Value]) -> Value {
    match multi_faced_parts(entry, list) {
        Some((f, b)) => json!({ "front": f.to_value(), "back": b.to_value() }),
        None => Value::Null,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_helpers() {
        assert_eq!(curly_quotes("\"It's\" 'x'"), "“It’s” ‘x’");
        assert_eq!(import_rules_text(&json!({"oracle_text": "Flying (This creature can't be blocked.)"})), "Flying {i}(This creature can’t be blocked.){/i}");
        assert_eq!(import_rules_text(&json!({"oracle_text": "Landfall — Whenever a land enters, draw."})), "{i}Landfall{/i} — Whenever a land enters, draw.");
        assert_eq!(import_rules_text(&json!({"oracle_text": "[+1]: Scry 1.\n[−2]: Draw.\n[0]: Untap {Q}."})), "{+1}: Scry 1.\n{-2}: Draw.\n{+0}: Untap {untap}.");
        assert_eq!(import_flavor_text("\"Hi,\" *she* said\nlater"), "“Hi,” {/i}she{i} said{lns}later");
        assert_eq!(colors_of("{2}{W/U}{b}"), vec!["W", "U"]);
        assert_eq!(roman_numeral(14), "XIV");
        assert_eq!(set_symbol_path(Some(&json!("PMEI")), Some(&json!("mythic"))), "/img/setSymbols/official/sld-m.svg");
        assert_eq!(set_symbol_path(None, None), "/img/setSymbols/official/cmd-c.svg");
        assert_eq!(roll_text("Roll a d20.\n1—9 | Draw a card.\n20 | Win $&."), Some("Roll a d20.\n{roll1—9} Draw a card.\n{roll20} Win 20 | Win $&..".to_string()));
    }

    #[test]
    fn parsers() {
        let s = parse_saga_chapters("(As this Saga enters...)\nI — Draw.\nII, III — Scry 2.");
        assert_eq!(s, vec![("Draw.".to_string(), 1), ("Scry 2.".to_string(), 2)]);
        let c = parse_class_levels("(Gain the next level as a sorcery.)\nFirst.\n{1}{G}: Level 2\nSecond.");
        assert_eq!(c[0].1, "(Gain the next level as a sorcery.){lns}{bar}{lns}First.");
        assert_eq!(c[1], ("{1}{G}:".to_string(), "Second.".to_string()));
        let st = parse_station("Station (Tap another creature.)\nSTATION 7+\n7+ | Flying").unwrap();
        assert_eq!(st.0, "Station {i}(Tap another creature.){/i}");
        assert_eq!(st.1, vec![("7+".to_string(), "Flying".to_string())]);
        let lv = parse_leveler(&json!({"layout": "leveler", "name": "X", "oracle_text": "Level up {2} (Pay.)\nLEVEL 1-3\n2/2\nFlying\nLEVEL 4+\n4/4"})).unwrap();
        assert_eq!(lv["levels"][0]["pt"], json!("2/2"));
        assert_eq!(lv["levelUpText"], json!("Level up {2} {i}(Pay.){/i}"));
        let txt = scryfall_card_from_text("Bolt {R}\nInstant\nDeal 3.\n");
        assert_eq!(txt, json!({"name": "Bolt", "lang": "en", "mana_cost": "{R}", "type_line": "Instant", "oracle_text": "Deal 3."}));
    }

    #[test]
    fn faces_and_text_import() {
        let obj = json!({"name": "A // B", "set": "abc", "rarity": "rare", "lang": "en", "layout": "transform", "image_uris": {"art_crop": "u"},
            "card_faces": [{"object": "card_face", "name": "A", "type_line": "Creature", "power": "1", "toughness": "1", "mana_cost": "{G}", "oracle_text": "x"},
                           {"object": "card_face", "name": "B", "type_line": "Creature", "power": "3", "toughness": "3", "oracle_text": "y"}]});
        let list = scryfall_faces(&obj);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0]["set"], json!("abc"));
        let mut card = new_card();
        card["version"] = json!("m15TransformFront");
        card["text"] = json!({"title": {"name": "Title", "text": "old"}, "mana": {"text": ""}, "type": {"text": ""}, "rules": {"text": ""}, "pt": {"text": ""}, "pt2": {"text": ""}, "reminder": {"text": ""}});
        let r = apply_scryfall_text(&card, &list, None, &ImportOptions::default());
        assert!(r.stopped.is_none());
        let t = &r.card["text"];
        assert_eq!(t["title"]["text"], json!("A"));
        assert_eq!(t["pt"]["text"], json!("1/1"));
        assert_eq!(t["pt2"]["text"], json!("3/3"));
        assert_eq!(t["reminder"]["text"], json!("3/3"));
        assert_eq!(t["title"]["fontSize"], json!(0));
        assert_eq!(r.set_symbol.unwrap()["path"], json!("/img/setSymbols/official/abc-r.svg"));
    }

    #[test]
    fn whole_import() {
        let spec = json!({"name": "Grizzly", "manaCost": "{1}{G}", "typeLine": "Creature — Bear", "rules": "", "power": 2, "toughness": 2, "rarity": "uncommon", "setCode": "sf"});
        let mut card = new_card();
        card["text"] = json!({"title": {"text": ""}, "mana": {"text": ""}, "type": {"text": ""}, "rules": {"text": ""}, "pt": {"text": ""}});
        let mut o = ImportOptions::default();
        o.0.insert("card".into(), card);
        o.0.insert("style".into(), json!("M15Regular-1"));
        let r = card_from_spec(&spec, &o).unwrap();
        let c = &r["card"];
        assert_eq!(c["text"]["pt"]["text"], json!("2/2"));
        assert_eq!(c["sfAutoFrame"], json!("M15Regular-1"));
        assert_eq!(c["infoRarity"], json!("U"));
        assert_eq!(c["infoSet"], json!("SF"));
        assert_eq!(c["frames"][0]["name"], json!("Green Power/Toughness"));
        assert_eq!(r["needsFit"], json!(["setSymbol"]));
        o.0.insert("catalog".into(), json!({}));
        assert_eq!(card_from_spec(&spec, &o).unwrap_err(), "catalog");
    }
}
