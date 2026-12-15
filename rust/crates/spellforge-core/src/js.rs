//! JavaScript value semantics the engine relies on.
//!
//! The JS engine (engine/*.js) is the reference: saved cards were made by JavaScript, so number
//! formatting, string coercion, truthiness, rounding and object key order must come out exactly as
//! JavaScript gives them. Everything here follows the ECMAScript specification.

use serde_json::{Map, Number, Value};

// ------------------------------------------------------------------------------------- numbers

/// `Number.prototype.toString()` of a number (shortest round-trip digits, JS layout).
pub fn num_to_string(x: f64) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x == 0.0 {
        return "0".into(); // -0 prints as "0"
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    let mut buf = ryu::Buffer::new();
    let s = buf.format_finite(x.abs());
    // Split ryu's output into significant digits and a decimal exponent.
    let (mantissa, exp10): (&str, i32) = match s.find('e') {
        Some(i) => (&s[..i], s[i + 1..].parse().unwrap_or(0)),
        None => (s, 0),
    };
    let (int_part, frac_part) = match mantissa.find('.') {
        Some(i) => (&mantissa[..i], &mantissa[i + 1..]),
        None => (mantissa, ""),
    };
    let mut digits: String = format!("{int_part}{frac_part}");
    // value = 0.digits * 10^n where n = len(int_part) + exp10, after stripping leading zeros.
    let mut n = int_part.len() as i32 + exp10;
    let lead = digits.bytes().take_while(|&b| b == b'0').count();
    digits.drain(..lead);
    n -= lead as i32;
    while digits.ends_with('0') {
        digits.pop();
    }
    if digits.is_empty() {
        return "0".into();
    }
    let k = digits.len() as i32;
    let mut out = String::new();
    if x < 0.0 {
        out.push('-');
    }
    if k <= n && n <= 21 {
        out.push_str(&digits);
        for _ in 0..(n - k) {
            out.push('0');
        }
    } else if 0 < n && n <= 21 {
        out.push_str(&digits[..n as usize]);
        out.push('.');
        out.push_str(&digits[n as usize..]);
    } else if -6 < n && n <= 0 {
        out.push_str("0.");
        for _ in 0..(-n) {
            out.push('0');
        }
        out.push_str(&digits);
    } else {
        out.push_str(&digits[..1]);
        if k > 1 {
            out.push('.');
            out.push_str(&digits[1..]);
        }
        out.push('e');
        let e = n - 1;
        out.push(if e < 0 { '-' } else { '+' });
        out.push_str(&e.abs().to_string());
    }
    out
}

/// A JSON number written the way `JSON.stringify` writes a JS number; NaN and Infinity give null.
pub fn num(x: f64) -> Value {
    if !x.is_finite() {
        return Value::Null;
    }
    let s = num_to_string(x);
    match serde_json::from_str::<Number>(&s) {
        Ok(n) => Value::Number(n),
        Err(_) => Value::Null,
    }
}

/// A JSON number from an integer.
pub fn int(i: i64) -> Value {
    Value::Number(Number::from(i))
}

/// JS whitespace and line terminators (the set `trim()` and `\s` use).
pub fn is_ws(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}'
    )
}

/// `String.prototype.trim()`.
pub fn trim(s: &str) -> &str {
    s.trim_matches(is_ws)
}

/// StringToNumber: the number a string converts to with `Number(s)`.
pub fn string_to_number(s: &str) -> f64 {
    let t = trim(s);
    if t.is_empty() {
        return 0.0;
    }
    let radix = |p: &str, r: u32| -> f64 {
        if p.is_empty() || !p.chars().all(|c| c.is_digit(r)) {
            return f64::NAN;
        }
        let mut v = 0f64;
        for c in p.chars() {
            v = v * r as f64 + c.to_digit(r).unwrap() as f64;
        }
        v
    };
    let lower = t.get(..2).map(|p| p.to_ascii_lowercase());
    match lower.as_deref() {
        Some("0x") => return radix(&t[2..], 16),
        Some("0o") => return radix(&t[2..], 8),
        Some("0b") => return radix(&t[2..], 2),
        _ => {}
    }
    let (sign, body) = match t.as_bytes()[0] {
        b'+' => (1.0, &t[1..]),
        b'-' => (-1.0, &t[1..]),
        _ => (1.0, t),
    };
    if body == "Infinity" {
        return sign * f64::INFINITY;
    }
    if !is_decimal_literal(body) {
        return f64::NAN;
    }
    sign * body.parse::<f64>().unwrap_or(f64::NAN)
}

/// StrUnsignedDecimalLiteral: digits [. digits] [e[+-]digits], or . digits [exponent].
fn is_decimal_literal(s: &str) -> bool {
    let b = s.as_bytes();
    let mut i = 0;
    let int_digits = b.iter().take_while(|c| c.is_ascii_digit()).count();
    i += int_digits;
    let mut frac_digits = 0;
    if i < b.len() && b[i] == b'.' {
        i += 1;
        frac_digits = b[i..].iter().take_while(|c| c.is_ascii_digit()).count();
        i += frac_digits;
    }
    if int_digits == 0 && frac_digits == 0 {
        return false;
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

/// `parseFloat(s)`.
pub fn parse_float(s: &str) -> f64 {
    let t = s.trim_start_matches(is_ws);
    let (sign, body) = match t.chars().next() {
        Some('+') => (1.0, &t[1..]),
        Some('-') => (-1.0, &t[1..]),
        _ => (1.0, t),
    };
    if body.starts_with("Infinity") {
        return sign * f64::INFINITY;
    }
    // Longest prefix that is a decimal literal.
    let b = body.as_bytes();
    let mut best = 0;
    for end in (1..=b.len()).rev() {
        if body.is_char_boundary(end) && is_decimal_literal(&body[..end]) {
            best = end;
            break;
        }
    }
    if best == 0 {
        return f64::NAN;
    }
    sign * body[..best].parse::<f64>().unwrap_or(f64::NAN)
}

/// `parseInt(s, 10)`.
pub fn parse_int10(s: &str) -> f64 {
    let t = s.trim_start_matches(is_ws);
    let (sign, body) = match t.chars().next() {
        Some('+') => (1.0, &t[1..]),
        Some('-') => (-1.0, &t[1..]),
        _ => (1.0, t),
    };
    let digits: String = body.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return f64::NAN;
    }
    sign * digits.parse::<f64>().unwrap_or(f64::NAN)
}

/// `Math.round(x)`: nearest integer, halves toward +Infinity.
pub fn round(x: f64) -> f64 {
    if !x.is_finite() || x == 0.0 {
        return x;
    }
    let f = x.floor();
    let r = if x - f >= 0.5 { f + 1.0 } else { f };
    if r == 0.0 && x < 0.0 {
        -0.0
    } else {
        r
    }
}

/// `x.toFixed(digits)`: exact decimal rounding, exact halves away from zero.
pub fn to_fixed(x: f64, digits: usize) -> String {
    if !x.is_finite() {
        return num_to_string(x);
    }
    if x.abs() >= 1e21 {
        return num_to_string(x);
    }
    let neg = x < 0.0;
    let a = x.abs();
    let s = if is_exact_half(a, digits as u32) {
        // Rust's formatter rounds exact halves to even; JS picks the larger magnitude.
        let scale = 10f64.powi(digits as i32);
        let up = (a * scale).floor() + 1.0;
        let whole = format!("{:.0}", up);
        insert_point(&whole, digits)
    } else {
        format!("{:.*}", digits, a)
    };
    // (JS keeps the sign even when the digits are all zero: (-0.00001).toFixed(2) is "-0.00".)
    if neg {
        format!("-{s}")
    } else {
        s
    }
}

fn insert_point(whole: &str, digits: usize) -> String {
    if digits == 0 {
        return whole.to_string();
    }
    let padded = if whole.len() <= digits { format!("{}{}", "0".repeat(digits + 1 - whole.len()), whole) } else { whole.to_string() };
    let cut = padded.len() - digits;
    format!("{}.{}", &padded[..cut], &padded[cut..])
}

/// True when a * 10^digits has a fractional part of exactly one half (in exact arithmetic).
fn is_exact_half(a: f64, digits: u32) -> bool {
    if a == 0.0 {
        return false;
    }
    let bits = a.to_bits();
    let exp = ((bits >> 52) & 0x7ff) as i32;
    let frac = bits & ((1u64 << 52) - 1);
    let (mant, e2) = if exp == 0 { (frac, -1074) } else { (frac | (1u64 << 52), exp - 1075) };
    if e2 >= 0 {
        return false; // an integer
    }
    // 2 * a * 10^d = mant * 2 * 10^d / 2^(-e2) must be an odd integer.
    let shift = (-e2) as u32;
    if shift > 120 || digits > 20 {
        return false;
    }
    let num = (mant as u128) * 2 * 10u128.pow(digits);
    if num.trailing_zeros() < shift {
        return false;
    }
    (num >> shift) & 1 == 1
}

// ------------------------------------------------------------------------------------- coercion

/// `ToNumber(v)`; `None` is undefined (NaN).
pub fn to_number(v: Option<&Value>) -> f64 {
    match v {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) => string_to_number(s),
        Some(Value::Array(_)) => string_to_number(&to_string(v)),
        Some(Value::Object(_)) => f64::NAN,
    }
}

/// The f64 of a JSON number value (how JavaScript holds it).
pub fn number_value(n: &Number) -> f64 {
    n.as_f64().unwrap_or(f64::NAN)
}

/// `String(v)`; `None` is undefined.
pub fn to_string(v: Option<&Value>) -> String {
    match v {
        None => "undefined".into(),
        Some(Value::Null) => "null".into(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => num_to_string(number_value(n)),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(a)) => a
            .iter()
            .map(|x| match x {
                Value::Null => String::new(),
                other => to_string(Some(other)),
            })
            .collect::<Vec<_>>()
            .join(","),
        Some(Value::Object(_)) => "[object Object]".into(),
    }
}

/// Truthiness of a value; `None` is undefined.
pub fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => {
            let f = number_value(n);
            f != 0.0 && !f.is_nan()
        }
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

/// `v || fallback` where the result is used as a string.
pub fn str_or(v: Option<&Value>, fallback: &str) -> String {
    if truthy(v) {
        to_string(v)
    } else {
        fallback.to_string()
    }
}

/// `v == s` (loose equality with a string).
pub fn loose_eq_str(v: Option<&Value>, s: &str) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::String(x)) => x == s,
        Some(Value::Number(n)) => number_value(n) == string_to_number(s),
        Some(Value::Bool(b)) => (if *b { 1.0 } else { 0.0 }) == string_to_number(s),
        Some(Value::Array(_)) => to_string(v) == s,
        Some(Value::Object(_)) => "[object Object]" == s,
    }
}

/// `v !== null && typeof v === 'object' && !Array.isArray(v)`.
pub fn as_plain(v: Option<&Value>) -> Option<&Map<String, Value>> {
    match v {
        Some(Value::Object(m)) => Some(m),
        _ => None,
    }
}

/// True when a key is an array index ("0".."4294967294" in canonical form).
pub fn is_index_key(k: &str) -> bool {
    if k.is_empty() || k.len() > 10 || !k.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    if k.len() > 1 && k.starts_with('0') {
        return false;
    }
    k.parse::<u64>().map(|n| n < 4_294_967_295).unwrap_or(false)
}

/// `Object.keys(map)`: integer-like keys first, ascending, then the others in insertion order.
pub fn keys(m: &Map<String, Value>) -> Vec<String> {
    let mut idx: Vec<(u64, &String)> = m.keys().filter(|k| is_index_key(k)).map(|k| (k.parse::<u64>().unwrap(), k)).collect();
    idx.sort_by_key(|(n, _)| *n);
    let mut out: Vec<String> = idx.into_iter().map(|(_, k)| k.clone()).collect();
    out.extend(m.keys().filter(|k| !is_index_key(k)).cloned());
    out
}

/// Deep equality as `JSON.stringify(a) === JSON.stringify(b)` would judge it, with keys named
/// `skip` left out (any value) and numbers compared as JavaScript numbers.
pub fn same_json(a: &Value, b: &Value, skip: Option<&str>) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => {
            let (x, y) = (number_value(x), number_value(y));
            x == y || (!x.is_finite() && !y.is_finite())
        }
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(p, q)| same_json(p, q, skip)),
        (Value::Object(x), Value::Object(y)) => {
            let kx: Vec<String> = keys(x).into_iter().filter(|k| Some(k.as_str()) != skip).collect();
            let ky: Vec<String> = keys(y).into_iter().filter(|k| Some(k.as_str()) != skip).collect();
            kx == ky && kx.iter().all(|k| same_json(&x[k], &y[k], skip))
        }
        _ => a == b,
    }
}

// ------------------------------------------------------------------------------------- arithmetic

/// `a + b` with JavaScript's rules (string concatenation when either side is a string).
pub fn add(a: Option<&Value>, b: Option<&Value>) -> Value {
    let is_strish = |v: Option<&Value>| matches!(v, Some(Value::String(_)) | Some(Value::Array(_)) | Some(Value::Object(_)));
    if is_strish(a) || is_strish(b) {
        let sa = if a.is_none() { "undefined".to_string() } else { to_string(a) };
        let sb = if b.is_none() { "undefined".to_string() } else { to_string(b) };
        return Value::String(sa + &sb);
    }
    num(to_number(a) + to_number(b))
}

/// `a + b` as a number when neither side is a string, kept as f64 (NaN preserved).
pub fn add_f(a: Option<&Value>, b: f64) -> Result<f64, String> {
    match a {
        Some(Value::String(_)) | Some(Value::Array(_)) | Some(Value::Object(_)) => Err(to_string(a) + &num_to_string(b)),
        _ => Ok(to_number(a) + b),
    }
}

/// A JavaScript value in an arithmetic chain: undefined, a computed number (NaN kept), or a JSON
/// value carried as it is (so a copied number keeps its own text).
#[derive(Debug, Clone, PartialEq)]
pub enum Jv {
    Undef,
    Num(f64),
    Val(Value),
}

impl Jv {
    pub fn of(v: Option<&Value>) -> Jv {
        match v {
            None => Jv::Undef,
            Some(x) => Jv::Val(x.clone()),
        }
    }
    pub fn num(&self) -> f64 {
        match self {
            Jv::Undef => f64::NAN,
            Jv::Num(f) => *f,
            Jv::Val(v) => to_number(Some(v)),
        }
    }
    fn is_strish(&self) -> bool {
        matches!(self, Jv::Val(Value::String(_)) | Jv::Val(Value::Array(_)) | Jv::Val(Value::Object(_)))
    }
    pub fn string(&self) -> String {
        match self {
            Jv::Undef => "undefined".into(),
            Jv::Num(f) => num_to_string(*f),
            Jv::Val(v) => to_string(Some(v)),
        }
    }
    /// `a + b`.
    pub fn add(&self, b: &Jv) -> Jv {
        if self.is_strish() || b.is_strish() {
            Jv::Val(Value::String(self.string() + &b.string()))
        } else {
            Jv::Num(self.num() + b.num())
        }
    }
    /// The JSON value to store; None for undefined (the key is left out).
    pub fn value(&self) -> Option<Value> {
        match self {
            Jv::Undef => None,
            Jv::Num(f) => Some(num(*f)),
            Jv::Val(v) => Some(v.clone()),
        }
    }
    pub fn truthy(&self) -> bool {
        match self {
            Jv::Undef => false,
            Jv::Num(f) => *f != 0.0 && !f.is_nan(),
            Jv::Val(v) => truthy(Some(v)),
        }
    }
}

/// `obj[key] = v` (undefined removes the key, which JSON output leaves out anyway).
pub fn set(obj: &mut Map<String, Value>, key: &str, v: Jv) {
    match v.value() {
        Some(x) => {
            obj.insert(key.to_string(), x);
        }
        None => {
            obj.shift_remove(key);
        }
    }
}

/// Length of a string in UTF-16 units (JavaScript's `length`).
pub fn utf16_len(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

/// `s.slice(from)` with `from` in UTF-16 units (a position inside a surrogate pair rounds up).
pub fn slice_utf16_from(s: &str, from: usize) -> &str {
    let mut units = 0;
    for (i, c) in s.char_indices() {
        if units >= from {
            return &s[i..];
        }
        units += c.len_utf16();
    }
    ""
}

/// Character helpers: JS string length / indexing in UTF-16 units, approximated per char (all
/// strings the engine indexes this way are ASCII codes like "W", "WL", "BALT").
pub fn char_at(s: &str, i: usize) -> Option<char> {
    s.chars().nth(i)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn number_strings_match_js() {
        let cases: &[(f64, &str)] = &[
            (0.0, "0"),
            (-0.0, "0"),
            (1.0, "1"),
            (2010.0, "2010"),
            (0.1, "0.1"),
            (0.1 + 0.2, "0.30000000000000004"),
            (137.0 / 2814.0, "0.04868514570007108"),
            (1e21, "1e+21"),
            (1e20, "100000000000000000000"),
            (1.5e-7, "1.5e-7"),
            (0.000001, "0.000001"),
            (1e-7, "1e-7"),
            (-2.5, "-2.5"),
            (123456789012.5, "123456789012.5"),
            (0.07661691542288557, "0.07661691542288557"),
            (f64::NAN, "NaN"),
            (f64::INFINITY, "Infinity"),
            (5e-324, "5e-324"),
            (1.7976931348623157e308, "1.7976931348623157e+308"),
        ];
        for (x, s) in cases {
            assert_eq!(num_to_string(*x), *s, "{x}");
        }
    }

    #[test]
    fn rounding_and_fixed() {
        assert_eq!(round(2.5), 3.0);
        assert_eq!(round(-2.5), -2.0);
        assert_eq!(round(-0.4).to_bits(), (-0.0f64).to_bits());
        assert_eq!(to_fixed(1.03125, 4), "1.0313");
        assert_eq!(to_fixed(0.5, 0), "1");
        assert_eq!(to_fixed(1.005, 2), "1.00"); // 1.005 is below the half in binary
        assert_eq!(to_fixed(0.1234567, 4), "0.1235");
        assert_eq!(to_fixed(f64::NAN, 4), "NaN");
        assert_eq!(to_fixed(-1.25, 1), "-1.3");
        assert_eq!(to_fixed(1e21, 2), "1e+21");
    }

    #[test]
    fn coercion() {
        assert_eq!(string_to_number(" 12 "), 12.0);
        assert_eq!(string_to_number(""), 0.0);
        assert!(string_to_number("1px").is_nan());
        assert_eq!(string_to_number("0x10"), 16.0);
        assert_eq!(string_to_number("-Infinity"), f64::NEG_INFINITY);
        assert_eq!(string_to_number(".5e1"), 5.0);
        assert!(string_to_number(".").is_nan());
        assert_eq!(parse_float("1.5abc"), 1.5);
        assert_eq!(parse_float("1e3x"), 1000.0);
        assert!(parse_float("abc").is_nan());
        assert_eq!(parse_int10("42.9"), 42.0);
        assert_eq!(to_string(Some(&serde_json::json!([1, null, "a"]))), "1,,a");
        assert!(loose_eq_str(Some(&serde_json::json!(["en"])), "en"));
        assert!(!truthy(Some(&serde_json::json!(0))));
        assert!(truthy(Some(&serde_json::json!({}))));
    }

    #[test]
    fn key_order_like_js() {
        let v: Value = serde_json::from_str(r#"{"b":1,"2":0,"a":1,"1":0,"01":0}"#).unwrap();
        assert_eq!(keys(v.as_object().unwrap()), vec!["1", "2", "b", "a", "01"]);
    }

    #[test]
    fn json_numbers() {
        assert_eq!(serde_json::to_string(&num(2010.0)).unwrap(), "2010");
        assert_eq!(serde_json::to_string(&num(1e21)).unwrap(), "1e+21");
        assert_eq!(num(f64::NAN), Value::Null);
        assert_eq!(serde_json::to_string(&add(Some(&serde_json::json!("0.5")), Some(&num(0.1)))).unwrap(), "\"0.50.1\"");
    }
}
