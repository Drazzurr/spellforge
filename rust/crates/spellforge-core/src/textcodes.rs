//! Card text codes: the whole-text rewrites, the word / {code} tokenizer and the code kinds the
//! typesetter uses (same results as engine/text/preprocess.js), plus a text checker for tools.
//!
//! Measuring and fitting stay in the JS typesetter, because fit decisions depend on the
//! browser's own glyph widths. This module gives the same token list, so tools can check text
//! (unknown codes, unclosed braces, unknown mana symbols) without a canvas.

use crate::js;
use crate::jsre::Regex;
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::sync::OnceLock;

macro_rules! re {
    ($pat:expr, $flags:expr) => {{
        static R: OnceLock<Regex> = OnceLock::new();
        R.get_or_init(|| Regex::new($pat, $flags))
    }};
}

const BOX_NAMES_WITHOUT_REMINDERS: &[&str] = &["Title", "Type", "Mana Cost", "Power/Toughness"];
/// What {flavor} and {divider} become: the flavour bar between rules and flavour text.
pub const FLAVOR_BAR: &str = "{/indent}{lns}{bar}{lns}{fixtextalign}";

/// The name ~ and {cardname} stand for: the nickname when the card has that box, else the title.
pub fn inline_card_name(card: &Value) -> String {
    let text = card.get("text");
    if !js::truthy(text) || !js::truthy(text.unwrap().get("title")) {
        return "unnamed".into();
    }
    let text = text.unwrap();
    let mut name: Option<Value> = Some(match text["title"].get("text") {
        v if js::truthy(v) => v.unwrap().clone(),
        _ => json!("unnamed"),
    });
    if js::truthy(text.get("nickname")) {
        name = text["nickname"].get("text").cloned();
    }
    let s = match &name {
        None | Some(Value::Null) => String::new(),
        v => js::to_string(v.as_ref()),
    };
    re!(r"\{[^}]+\}", "g").replace(&s, "")
}

/// Splits a box string at its flavour text: (rules, flavour). Card Conjurer takes the position
/// of {flavor}; only when that position is 0 does it look for '///' instead.
fn split_at_flavor(raw: &str) -> (String, String) {
    let mut at = raw.find("{flavor}").map(|i| i as i64).unwrap_or(-1);
    if at == 0 {
        at = raw.find("///").map(|i| i as i64).unwrap_or(-1);
    }
    if at >= 0 {
        let at = at as usize;
        (raw[..at].to_string(), raw[at..].to_string())
    } else {
        (raw.to_string(), String::new())
    }
}

/// Options of [`prepare_raw_text`] (the JS option names).
#[derive(Debug, Clone, Default)]
pub struct PrepareOptions {
    pub hide_reminder_text: bool,
    pub italicize_reminder_text: bool,
    /// The copyright line for 'wizards' / 'copyright' boxes; None leaves the box as it is.
    pub copyright: Option<Value>,
    pub fields: Map<String, Value>,
}

impl PrepareOptions {
    pub fn from_value(o: &Value) -> PrepareOptions {
        PrepareOptions {
            hide_reminder_text: js::truthy(o.get("hideReminderText")),
            italicize_reminder_text: js::truthy(o.get("italicizeReminderText")),
            copyright: match o.get("copyright") {
                None | Some(Value::Null) => None,
                Some(v) => Some(v.clone()),
            },
            fields: o.get("fields").and_then(Value::as_object).cloned().unwrap_or_default(),
        }
    }
}

/// The box string after every whole-text rewrite (reminder options, caps, card name, '///' and
/// '//', flavour style for the card's version, ' - ' dashes).
pub fn prepare_raw_text(bx: &Value, card: &Value, o: &PrepareOptions) -> String {
    let mut raw = match bx.get("text") {
        None | Some(Value::Null) => String::new(),
        v => js::to_string(v),
    };
    let name = bx.get("name");
    let reminder_box = js::truthy(name) && !name.and_then(Value::as_str).is_some_and(|n| BOX_NAMES_WITHOUT_REMINDERS.contains(&n));
    if o.hide_reminder_text && reminder_box {
        let (rules, flavor) = split_at_flavor(&raw);
        raw = re!(r" ?{i}\([^\)]+\){\/i}", "g").replace(&rules, "") + &flavor;
    } else if o.italicize_reminder_text && reminder_box {
        let (rules, flavor) = split_at_flavor(&raw);
        raw = re!(r"\(([^)]+)\)", "g").replace(&rules, "{i}($1){/i}") + &flavor;
    }
    if js::truthy(bx.get("allCaps")) {
        raw = raw.to_uppercase();
    }
    let name_s = name.and_then(Value::as_str);
    if matches!(name_s, Some("wizards") | Some("copyright")) {
        if let Some(c) = &o.copyright {
            if c != &json!("") || js::truthy(card.get("margins")) {
                raw = js::to_string(Some(c));
                if raw == "none" {
                    raw.clear();
                }
            }
        }
    }
    let lower = raw.to_lowercase();
    if lower.contains("{cardname}") || lower.contains('~') {
        raw = re!(r"{cardname}|~", "gi").replace(&raw, &inline_card_name(card));
    }
    let artist_empty = match o.fields.get("info-artist") {
        None | Some(Value::Null) => true,
        Some(v) => v == &json!(""),
    };
    if artist_empty {
        raw = raw.replacen("\u{FFEE}{savex2}{elemidinfo-artist}", "", 1);
    }
    if raw.contains("///") {
        raw = raw.replace("///", "{flavor}");
    }
    if raw.contains("//") {
        raw = raw.replace("//", "{lns}");
    }
    match card.get("version").and_then(Value::as_str) {
        Some("pokemon") => raw = raw.replace("{flavor}", "{oldflavor}{fontsize-20}{fontgillsansbolditalic}"),
        Some("dossier") => raw = re!(r"{flavor}(.*)", "g").replace_fn(&raw, |m| format!("{FLAVOR_BAR}{}", m.str(0).replace("{flavor}", "").to_uppercase())),
        _ => {
            if !js::truthy(card.get("showsFlavorBar")) {
                raw = raw.replace("{flavor}", "{oldflavor}");
            }
        }
    }
    if bx.get("font").and_then(Value::as_str) == Some("saloongirl") {
        raw = raw.replace('*', "{fontbelerenbsc}*{fontsaloongirl}");
    }
    raw.replace(" - ", " — ")
}

fn is_cjk(c: char) -> bool {
    matches!(c as u32, 0x3000..=0x9FFF | 0xF900..=0xFAFF)
}

/// Breaks a string into words, single spaces and {codes}.
pub fn split_words(text: &str) -> Vec<String> {
    let mut out = vec![];
    let mut cur = String::new();
    for ch in text.chars() {
        match ch {
            '{' => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
                cur.push('{');
            }
            '}' => {
                cur.push('}');
                out.push(std::mem::take(&mut cur));
            }
            ' ' => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
                out.push(" ".into());
            }
            c => cur.push(c),
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// Words with Chinese / Japanese characters are broken into single characters.
fn split_cjk(words: Vec<String>) -> Vec<String> {
    let mut out = vec![];
    for w in words {
        if w.contains('{') || w == " " || !w.chars().any(is_cjk) {
            out.push(w);
        } else {
            out.extend(w.chars().map(String::from));
        }
    }
    out
}

/// Box settings the tokenizer reads.
#[derive(Debug, Clone, Copy, Default)]
pub struct TokenBox {
    pub mana_cost: bool,
    pub vertical: bool,
}

impl TokenBox {
    pub fn from_value(b: &Value) -> TokenBox {
        TokenBox { mana_cost: js::truthy(b.get("manaCost")), vertical: js::truthy(b.get("vertical")) }
    }
}

/// Words and codes for one box, ending with the '' that closes the last line. `start_size` is
/// the box's starting text size in px and `px01h` 1% of the card height in px (vertical text).
pub fn tokenize(raw: &str, bx: TokenBox, start_size: f64, px01h: f64) -> Vec<String> {
    let mut t = raw.replace('\n', "{line}").replace("{-}", "—").replace("{divider}", FLAVOR_BAR);
    let trimmed = js::trim(raw);
    if trimmed.starts_with("{flavor}") || trimmed.starts_with("{oldflavor}") {
        t = t.replace("{flavor}", "{i}").replace("{oldflavor}", "{i}");
    } else {
        t = t.replace("{flavor}", &format!("{FLAVOR_BAR}{{i}}")).replace("{oldflavor}", "{/indent}{lns}{lns}{up30}{i}");
    }
    let mut words = split_cjk(split_words(&t));
    if bx.mana_cost {
        words.retain(|w| w != " ");
    }
    if bx.vertical {
        words = vertical_words(&words, bx.mana_cost, start_size, px01h);
    }
    words.push(String::new());
    words
}

/// Vertical text: one character per line, spaces become a small step down.
fn vertical_words(words: &[String], mana_cost: bool, start_size: f64, px01h: f64) -> Vec<String> {
    let mut out = vec![];
    let last = words.len().wrapping_sub(1);
    for (index, w) in words.iter().enumerate() {
        if w.contains('{') && w.contains('}') {
            out.push(w.clone());
            out.push("{lns}".into());
        } else if w == " " {
            out.push(format!("{{down{}}}", js::num_to_string(px01h)));
        } else {
            for ch in w.chars() {
                if ch == '’' {
                    out.push(format!("{{right{}}}", js::num_to_string(start_size * 0.6)));
                    out.push("’".into());
                    out.push("{lns}".into());
                    out.push(format!("{{up{}}}", js::num_to_string(start_size * 0.75)));
                } else if mana_cost && index == last {
                    out.push(ch.to_string());
                } else {
                    out.push(ch.to_string());
                    out.push("{lns}".into());
                }
            }
        }
    }
    out
}

/// What a code means (`code` is [`code_of`] of the token). Tests run in Card Conjurer's order,
/// which matters: many are substring tests. `font_hold` is true right after a {roll}.
/// 'other' means "a symbol if the table has it, else plain text".
pub fn classify_code(code: &str, font_hold: bool) -> &'static str {
    let c = code;
    let eq = |s: &str| c == s;
    let has = |s: &str| c.contains(s);
    let tests: &[(&str, bool)] = &[
        ("line", eq("line")),
        ("lns", eq("lns") || eq("linenospace")),
        ("bullet", eq("bullet") || eq("•")),
        ("bar", eq("bar")),
        ("italic", eq("i")),
        ("/italic", eq("/i")),
        ("bold", eq("bold")),
        ("/bold", eq("/bold")),
        ("alignleft", eq("left")),
        ("aligncenter", eq("center")),
        ("alignright", eq("right")),
        ("justifyleft", eq("justify-left")),
        ("justifycenter", eq("justify-center")),
        ("justifyright", eq("justify-right")),
        ("ruby", c.starts_with("ruby:")),
        ("conditionalcolor", has("conditionalcolor")),
        ("fontcolor", has("fontcolor")),
        ("fontsize", has("fontsize")),
        ("font", has("font") || font_hold),
        ("outlinecolor", has("outlinecolor")),
        ("outline", has("outline")),
        ("linecap", has("linecap")),
        ("linejoin", has("linejoin")),
        ("upinline", has("upinline")),
        ("up", c.starts_with("up") && c != "up"),
        ("down", has("down")),
        ("moveleft", has("left")),
        ("moveright", has("right")),
        ("shadow", has("shadow")),
        ("planechase", eq("planechase")),
        ("indent", eq("indent")),
        ("/indent", eq("/indent")),
        ("elemid", has("elemid")),
        ("savex", eq("savex")),
        ("loadx", eq("loadx")),
        ("savex2", eq("savex2")),
        ("loadx2", eq("loadx2")),
        ("ptshift", has("ptshift")),
        ("rollcolor", has("rollcolor")),
        ("roll", has("roll")),
        ("permashift", has("permashift")),
        ("arcradius", has("arcradius")),
        ("arcstart", has("arcstart")),
        ("rotate", has("rotate")),
        ("manacolordefault", eq("manacolordefault")),
        ("manacolor", has("manacolor")),
        ("fixtextalign", has("fixtextalign")),
        ("kerning", has("kerning")),
    ];
    tests.iter().find(|(_, hit)| *hit).map(|(k, _)| *k).unwrap_or("other")
}

/// The code text of a token: lower case, first '{' and first '}' removed.
pub fn code_of(token: &str) -> String {
    token.to_lowercase().replacen('{', "", 1).replacen('}', "", 1)
}

/// True when a token goes through code handling (rather than being plain text).
pub fn is_code_token(token: &str, mana_cost: bool, font_hold: bool) -> bool {
    (token.contains('{') && token.contains('}')) || mana_cost || font_hold
}

// ---------------------------------------------------------------------------- symbols

/// Names of the built-in mana symbols (engine/symbols.js), without the sets that cards load.
pub fn builtin_symbol_names() -> &'static HashSet<String> {
    static NAMES: OnceLock<HashSet<String>> = OnceLock::new();
    NAMES.get_or_init(|| {
        let mut s: HashSet<String> = (0..=20).map(|n| n.to_string()).collect();
        let words = "w u b r g c x y z t untap s oldtap originaltap purple inf alchemy e a p \
            wu wb ub ur br bg rg rw gw gu 2w 2u 2b 2r 2g wp up bp rp gp h \
            wup wbp ubp urp brp bgp rgp rwp gwp gup purplew purpleu purpleb purpler purpleg 2purple purplep cw cu cb cr cg \
            bar whitebar brush whitebrush xxbgw xxbrg xxgub xxgwu xxrgw xxrwu xxubr xxurg xxwbr xxwub chaos tk planeswalker \
            +1 +2 +3 +4 +5 +6 +7 +8 +9 -1 -2 -3 -4 -5 -6 -7 -8 -9 -10 -11 -12 +0";
        s.extend(words.split_whitespace().map(String::from));
        s
    })
}

/// True when a code (lower case, braces removed) names a symbol, as written or reversed,
/// ignoring '/'. `extra` holds the names of symbol sets the card loads.
pub fn is_symbol_code(code: &str, extra: &HashSet<String>) -> bool {
    let k = code.replace('/', "");
    let rev: String = k.chars().rev().collect();
    let table = builtin_symbol_names();
    table.contains(&k) || table.contains(&rev) || extra.contains(&k) || extra.contains(&rev)
}

// ---------------------------------------------------------------------------- checking

/// One token of a checked text: the token, its code text and kind (None for plain words).
fn token_value(token: &str, kind: Option<&str>, symbol: Option<bool>) -> Value {
    let mut m = Map::new();
    m.insert("token".into(), Value::String(token.to_string()));
    if let Some(k) = kind {
        m.insert("code".into(), Value::String(code_of(token)));
        m.insert("kind".into(), Value::String(k.to_string()));
    }
    if let Some(s) = symbol {
        m.insert("symbol".into(), Value::Bool(s));
    }
    Value::Object(m)
}

/// Tokens of a mana cost string, each with its code and whether it names a known symbol.
pub fn mana_cost_tokens(cost: &str, extra: &HashSet<String>) -> Vec<Value> {
    tokenize(cost, TokenBox { mana_cost: true, vertical: false }, 0.0, 0.0)
        .into_iter()
        .filter(|t| !t.is_empty())
        .map(|t| {
            let code = code_of(&t);
            let kind = classify_code(&code, false);
            let symbol = kind == "other" && is_symbol_code(&code, extra);
            token_value(&t, Some(kind), Some(symbol))
        })
        .collect()
}

/// Checks a text box string: unclosed or stray braces, codes that are neither a known code nor
/// a symbol, and (for mana cost boxes) words that are not symbols. Returns
/// `{ tokens, problems: [{ code, token, index, message }] }`; the text is not changed.
pub fn check_text(text: &str, mana_cost: bool, extra: &HashSet<String>) -> Value {
    let mut problems = vec![];
    let mut depth = 0i32;
    for (i, c) in text.chars().enumerate() {
        match c {
            '{' => {
                if depth > 0 {
                    problems.push(json!({ "code": "nested-brace", "index": i, "message": "a '{' inside another code" }));
                }
                depth += 1;
            }
            '}' => {
                if depth == 0 {
                    problems.push(json!({ "code": "stray-brace", "index": i, "message": "a '}' with no '{' before it" }));
                } else {
                    depth -= 1;
                }
            }
            _ => {}
        }
    }
    if depth > 0 {
        problems.push(json!({ "code": "unclosed-brace", "message": "a '{' is never closed" }));
    }
    let words = tokenize(text, TokenBox { mana_cost, vertical: false }, 0.0, 0.0);
    let mut tokens = vec![];
    let mut font_hold = false;
    for (i, w) in words.iter().enumerate() {
        if w.is_empty() || w == " " {
            continue;
        }
        if !is_code_token(w, mana_cost, font_hold) {
            tokens.push(token_value(w, None, None));
            continue;
        }
        let code = code_of(w);
        let kind = classify_code(&code, font_hold);
        font_hold = kind == "roll";
        let symbol = if kind == "other" { Some(is_symbol_code(&code, extra)) } else { None };
        if kind == "other" && symbol == Some(false) {
            let message = if w.contains('{') { format!("{w} is not a known code or symbol") } else { format!("{w} is not a mana symbol") };
            problems.push(json!({ "code": "unknown-code", "token": w, "index": i, "message": message }));
        }
        tokens.push(token_value(w, Some(kind), symbol));
    }
    json!({ "tokens": tokens, "problems": problems })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokenizer_matches_engine_rules() {
        assert_eq!(split_words("Add {G}{G}, then x"), vec!["Add", " ", "{G}", "{G}", ",", " ", "then", " ", "x"]);
        assert_eq!(tokenize("Hi\nthere{flavor}Old", TokenBox::default(), 10.0, 1.0), vec!["Hi", "{line}", "there", "{/indent}", "{lns}", "{bar}", "{lns}", "{fixtextalign}", "{i}", "Old", ""]);
        assert_eq!(tokenize("{flavor}Only", TokenBox::default(), 10.0, 1.0), vec!["{i}", "Only", ""]);
        assert_eq!(tokenize("{2} {W}", TokenBox { mana_cost: true, vertical: false }, 0.0, 0.0), vec!["{2}", "{W}", ""]);
        assert_eq!(tokenize("日本 a", TokenBox::default(), 0.0, 0.0), vec!["日", "本", " ", "a", ""]);
        assert_eq!(tokenize("a’ b", TokenBox { mana_cost: false, vertical: true }, 10.0, 2.5), vec!["a", "{lns}", "{right6}", "’", "{lns}", "{up7.5}", "{down2.5}", "b", "{lns}", ""]);
        assert_eq!(classify_code("fontsize12", false), "fontsize");
        assert_eq!(classify_code("left20", false), "moveleft");
        assert_eq!(classify_code("left", false), "alignleft");
        assert_eq!(classify_code("up", false), "other");
        assert_eq!(classify_code("w", true), "font");
        assert_eq!(code_of("{W/U}"), "w/u");
    }

    #[test]
    fn whole_text_rewrites() {
        let card = json!({"text": {"title": {"text": "Bolt {i}x{/i}"}}, "version": "m15"});
        let bx = json!({"name": "Rules", "text": "~ deals 3 - ok (reminder) // a///flv"});
        let o = PrepareOptions { italicize_reminder_text: true, ..Default::default() };
        assert_eq!(prepare_raw_text(&bx, &card, &o), "Bolt x deals 3 — ok {i}(reminder){/i} {lns} a{oldflavor}flv");
        let o = PrepareOptions { hide_reminder_text: true, ..Default::default() };
        let bx = json!({"name": "Rules", "text": "Fly {i}(no){/i}{flavor}(kept)"});
        assert_eq!(prepare_raw_text(&bx, &card, &o), "Fly{oldflavor}(kept)");
        let card2 = json!({"version": "dossier"});
        assert_eq!(prepare_raw_text(&json!({"text": "a{flavor}b{flavor}c"}), &card2, &PrepareOptions::default()), "a{/indent}{lns}{bar}{lns}{fixtextalign}BC");
        assert_eq!(inline_card_name(&json!({"text": {"title": {"text": "A"}, "nickname": {"text": "$&"}}})), "$&");
        // A '$&' in the name stands for the matched text when it replaces '~', as in JS.
        assert_eq!(prepare_raw_text(&json!({"text": "~!"}), &json!({"text": {"title": {"text": "$&x"}}, "showsFlavorBar": true}), &PrepareOptions::default()), "~x!");
    }

    #[test]
    fn checking() {
        let none = HashSet::new();
        let r = check_text("Pay {2}{W/U}: {fontsize5}{zz} {", false, &none);
        let codes: Vec<&str> = r["problems"].as_array().unwrap().iter().map(|p| p["code"].as_str().unwrap()).collect();
        assert_eq!(codes, vec!["unclosed-brace", "unknown-code"]);
        let m = mana_cost_tokens("{2}{G/P}{q}", &none);
        assert_eq!(m.iter().map(|t| t["symbol"].as_bool().unwrap()).collect::<Vec<_>>(), vec![true, true, false]);
        let extra: HashSet<String> = ["q".to_string()].into();
        assert_eq!(mana_cost_tokens("{q}", &extra)[0]["symbol"], json!(true));
    }
}
