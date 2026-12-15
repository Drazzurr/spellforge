//! A small backtracking regular-expression engine with JavaScript semantics.
//!
//! The import and text code ports patterns from the JS engine (lazy quantifiers, lookahead,
//! `[^]`, `\b`, Annex-B literal braces). Rust's `regex` crate has no lookahead and different
//! matching rules, so this engine implements the ECMAScript backtracking rules for the subset of
//! syntax the engine uses: literals, `.`, classes, `\d \w \s \b` and their negations, groups
//! (capturing, `(?:)`, `(?=)`, `(?!)`), alternation, `* + ? {n,m}` (greedy and lazy), `^ $`, and
//! the flags `g`, `i`, `s`. Positions are counted in chars.

use crate::js::is_ws;

#[derive(Debug, Clone)]
enum ClassItem {
    Ch(char),
    Range(char, char),
    Digit(bool),
    Word(bool),
    Space(bool),
}

#[derive(Debug, Clone)]
enum Node {
    Char(char),
    Any,
    Class { items: Vec<ClassItem>, negated: bool },
    Start,
    End,
    WordBoundary(bool),
    Group { alts: Vec<Vec<Node>>, cap: Option<usize> },
    Look { alts: Vec<Vec<Node>>, negate: bool },
    Repeat { node: Box<Node>, min: usize, max: usize, greedy: bool },
}

/// A compiled pattern.
#[derive(Debug, Clone)]
pub struct Regex {
    alts: Vec<Vec<Node>>,
    ncaps: usize,
    global: bool,
    icase: bool,
    dotall: bool,
}

/// Capture positions of one match: group 0 is the whole match.
#[derive(Debug, Clone)]
pub struct Captures {
    text: Vec<char>,
    groups: Vec<Option<(usize, usize)>>,
}

impl Captures {
    /// Text of group `i`, or None when it did not take part.
    pub fn get(&self, i: usize) -> Option<String> {
        self.groups.get(i).copied().flatten().map(|(a, b)| self.text[a..b].iter().collect())
    }
    /// Text of group `i`, or "" (JS `m[i] || ''` style is up to the caller).
    pub fn str(&self, i: usize) -> String {
        self.get(i).unwrap_or_default()
    }
    pub fn start(&self) -> usize {
        self.groups[0].unwrap().0
    }
    pub fn end(&self) -> usize {
        self.groups[0].unwrap().1
    }
    pub fn len(&self) -> usize {
        self.groups.len()
    }
    pub fn is_empty(&self) -> bool {
        self.groups.is_empty()
    }
}

struct Parser<'a> {
    p: &'a [char],
    i: usize,
    ncaps: usize,
}

impl<'a> Parser<'a> {
    fn peek(&self) -> Option<char> {
        self.p.get(self.i).copied()
    }

    fn alternation(&mut self) -> Vec<Vec<Node>> {
        let mut alts = vec![self.sequence()];
        while self.peek() == Some('|') {
            self.i += 1;
            alts.push(self.sequence());
        }
        alts
    }

    fn sequence(&mut self) -> Vec<Node> {
        let mut seq = Vec::new();
        while let Some(c) = self.peek() {
            if c == '|' || c == ')' {
                break;
            }
            let atom = self.atom();
            let atom = self.quantifier(atom);
            seq.push(atom);
        }
        seq
    }

    /// `{n}`, `{n,}`, `{n,m}` at the current position, without consuming on failure.
    fn brace_quantifier(&self) -> Option<(usize, usize, usize)> {
        let p = self.p;
        let mut j = self.i;
        if p.get(j) != Some(&'{') {
            return None;
        }
        j += 1;
        let s = j;
        while p.get(j).is_some_and(|c| c.is_ascii_digit()) {
            j += 1;
        }
        if j == s {
            return None;
        }
        let min: usize = p[s..j].iter().collect::<String>().parse().ok()?;
        let mut max = min;
        if p.get(j) == Some(&',') {
            j += 1;
            let s2 = j;
            while p.get(j).is_some_and(|c| c.is_ascii_digit()) {
                j += 1;
            }
            max = if j == s2 { usize::MAX } else { p[s2..j].iter().collect::<String>().parse().ok()? };
        }
        if p.get(j) != Some(&'}') {
            return None;
        }
        Some((min, max, j + 1))
    }

    fn quantifier(&mut self, atom: Node) -> Node {
        let (min, max) = match self.peek() {
            Some('*') => {
                self.i += 1;
                (0, usize::MAX)
            }
            Some('+') => {
                self.i += 1;
                (1, usize::MAX)
            }
            Some('?') => {
                self.i += 1;
                (0, 1)
            }
            Some('{') => match self.brace_quantifier() {
                Some((a, b, next)) => {
                    self.i = next;
                    (a, b)
                }
                None => return atom,
            },
            _ => return atom,
        };
        let greedy = if self.peek() == Some('?') {
            self.i += 1;
            false
        } else {
            true
        };
        Node::Repeat { node: Box::new(atom), min, max, greedy }
    }

    fn escape_char(&mut self) -> char {
        let c = self.p[self.i];
        self.i += 1;
        match c {
            'n' => '\n',
            'r' => '\r',
            't' => '\t',
            'v' => '\u{0B}',
            'f' => '\u{0C}',
            '0' => '\0',
            'u' | 'x' => {
                let n = if c == 'u' { 4 } else { 2 };
                let hex: String = self.p[self.i..(self.i + n).min(self.p.len())].iter().collect();
                if hex.len() == n {
                    if let Some(ch) = u32::from_str_radix(&hex, 16).ok().and_then(char::from_u32) {
                        self.i += n;
                        return ch;
                    }
                }
                c
            }
            other => other,
        }
    }

    fn atom(&mut self) -> Node {
        let c = self.p[self.i];
        self.i += 1;
        match c {
            '.' => Node::Any,
            '^' => Node::Start,
            '$' => Node::End,
            '(' => {
                let mut kind = 0; // 0 capture, 1 non-capture, 2 lookahead, 3 negative lookahead
                if self.peek() == Some('?') {
                    match self.p.get(self.i + 1) {
                        Some(':') => kind = 1,
                        Some('=') => kind = 2,
                        Some('!') => kind = 3,
                        _ => {}
                    }
                    if kind != 0 {
                        self.i += 2;
                    }
                }
                let cap = if kind == 0 {
                    self.ncaps += 1;
                    Some(self.ncaps)
                } else {
                    None
                };
                let alts = self.alternation();
                if self.peek() == Some(')') {
                    self.i += 1;
                }
                match kind {
                    2 => Node::Look { alts, negate: false },
                    3 => Node::Look { alts, negate: true },
                    _ => Node::Group { alts, cap },
                }
            }
            '[' => {
                let negated = if self.peek() == Some('^') {
                    self.i += 1;
                    true
                } else {
                    false
                };
                let mut items = Vec::new();
                while let Some(ch) = self.peek() {
                    if ch == ']' {
                        break;
                    }
                    let item = self.class_atom();
                    if self.peek() == Some('-') && self.p.get(self.i + 1).is_some_and(|&n| n != ']') {
                        if let ClassItem::Ch(a) = item {
                            self.i += 1;
                            if let ClassItem::Ch(b) = self.class_atom() {
                                items.push(ClassItem::Range(a, b));
                                continue;
                            }
                        }
                    }
                    items.push(item);
                }
                self.i += 1; // ']'
                Node::Class { items, negated }
            }
            '\\' => match self.peek() {
                Some('d') => self.class_esc(ClassItem::Digit(true)),
                Some('D') => self.class_esc(ClassItem::Digit(false)),
                Some('w') => self.class_esc(ClassItem::Word(true)),
                Some('W') => self.class_esc(ClassItem::Word(false)),
                Some('s') => self.class_esc(ClassItem::Space(true)),
                Some('S') => self.class_esc(ClassItem::Space(false)),
                Some('b') => {
                    self.i += 1;
                    Node::WordBoundary(true)
                }
                Some('B') => {
                    self.i += 1;
                    Node::WordBoundary(false)
                }
                _ => Node::Char(self.escape_char()),
            },
            other => Node::Char(other),
        }
    }

    fn class_esc(&mut self, item: ClassItem) -> Node {
        self.i += 1;
        Node::Class { items: vec![item], negated: false }
    }

    fn class_atom(&mut self) -> ClassItem {
        let c = self.p[self.i];
        self.i += 1;
        if c != '\\' {
            return ClassItem::Ch(c);
        }
        match self.peek() {
            Some('d') => {
                self.i += 1;
                ClassItem::Digit(true)
            }
            Some('D') => {
                self.i += 1;
                ClassItem::Digit(false)
            }
            Some('w') => {
                self.i += 1;
                ClassItem::Word(true)
            }
            Some('W') => {
                self.i += 1;
                ClassItem::Word(false)
            }
            Some('s') => {
                self.i += 1;
                ClassItem::Space(true)
            }
            Some('S') => {
                self.i += 1;
                ClassItem::Space(false)
            }
            Some('b') => {
                self.i += 1;
                ClassItem::Ch('\u{8}')
            }
            _ => ClassItem::Ch(self.escape_char()),
        }
    }
}

fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn is_line_terminator(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

/// Canonicalize for case-insensitive (non-unicode) matching.
fn canon(c: char) -> char {
    let mut up = c.to_uppercase();
    let u = up.next().unwrap_or(c);
    if up.next().is_some() {
        return c;
    }
    if (c as u32) >= 128 && (u as u32) < 128 {
        return c;
    }
    u
}

type Caps = Vec<Option<(usize, usize)>>;
type K<'k> = &'k mut dyn FnMut(usize, &mut Caps) -> bool;

impl Regex {
    /// Compiles a pattern with flags ("g", "i", "s" in any combination).
    pub fn new(pattern: &str, flags: &str) -> Regex {
        let chars: Vec<char> = pattern.chars().collect();
        let mut p = Parser { p: &chars, i: 0, ncaps: 0 };
        let alts = p.alternation();
        Regex { alts, ncaps: p.ncaps, global: flags.contains('g'), icase: flags.contains('i'), dotall: flags.contains('s') }
    }

    pub fn is_global(&self) -> bool {
        self.global
    }

    fn class_item(&self, item: &ClassItem, c: char) -> bool {
        match *item {
            ClassItem::Ch(a) => a == c || (self.icase && canon(a) == canon(c)),
            ClassItem::Range(a, b) => {
                (a..=b).contains(&c)
                    || (self.icase && {
                        let lc = c.to_lowercase().next().unwrap_or(c);
                        let uc = canon(c);
                        (a..=b).contains(&lc) || (a..=b).contains(&uc)
                    })
            }
            ClassItem::Digit(pos) => c.is_ascii_digit() == pos,
            ClassItem::Word(pos) => is_word(c) == pos,
            ClassItem::Space(pos) => is_ws(c) == pos,
        }
    }

    /// Single-char nodes: Some(matches?) ; None for nodes that are not single chars.
    fn single(&self, node: &Node, c: char) -> Option<bool> {
        match node {
            Node::Char(a) => Some(*a == c || (self.icase && canon(*a) == canon(c))),
            Node::Any => Some(self.dotall || !is_line_terminator(c)),
            Node::Class { items, negated } => Some(items.iter().any(|it| self.class_item(it, c)) != *negated),
            _ => None,
        }
    }

    fn is_single(node: &Node) -> bool {
        matches!(node, Node::Char(_) | Node::Any | Node::Class { .. })
    }

    fn m_alts(&self, t: &[char], alts: &[Vec<Node>], pos: usize, caps: &mut Caps, k: K) -> bool {
        for alt in alts {
            if self.m_seq(t, alt, pos, caps, k) {
                return true;
            }
        }
        false
    }

    fn m_seq(&self, t: &[char], seq: &[Node], pos: usize, caps: &mut Caps, k: K) -> bool {
        let Some(node) = seq.first() else {
            return k(pos, caps);
        };
        let rest = &seq[1..];
        match node {
            Node::Char(_) | Node::Any | Node::Class { .. } => pos < t.len() && self.single(node, t[pos]) == Some(true) && self.m_seq(t, rest, pos + 1, caps, k),
            Node::Start => pos == 0 && self.m_seq(t, rest, pos, caps, k),
            Node::End => pos == t.len() && self.m_seq(t, rest, pos, caps, k),
            Node::WordBoundary(want) => {
                let a = pos > 0 && is_word(t[pos - 1]);
                let b = pos < t.len() && is_word(t[pos]);
                ((a != b) == *want) && self.m_seq(t, rest, pos, caps, k)
            }
            Node::Group { alts, cap } => {
                let cap = *cap;
                for alt in alts {
                    let mut cont = |p: usize, caps: &mut Caps| {
                        let old = cap.map(|c| caps[c]);
                        if let Some(c) = cap {
                            caps[c] = Some((pos, p));
                        }
                        if self.m_seq(t, rest, p, caps, k) {
                            return true;
                        }
                        if let (Some(c), Some(o)) = (cap, old) {
                            caps[c] = o;
                        }
                        false
                    };
                    if self.m_seq(t, alt, pos, caps, &mut cont) {
                        return true;
                    }
                }
                false
            }
            Node::Look { alts, negate } => {
                let saved = caps.clone();
                let mut probe = caps.clone();
                let found = self.m_alts(t, alts, pos, &mut probe, &mut |_, _| true);
                if *negate {
                    return !found && self.m_seq(t, rest, pos, caps, k);
                }
                if !found {
                    return false;
                }
                *caps = probe;
                if self.m_seq(t, rest, pos, caps, k) {
                    return true;
                }
                *caps = saved;
                false
            }
            Node::Repeat { node: inner, min, max, greedy } => {
                if Self::is_single(inner) {
                    let mut count = 0;
                    while count < *max && pos + count < t.len() && self.single(inner, t[pos + count]) == Some(true) {
                        count += 1;
                    }
                    if count < *min {
                        return false;
                    }
                    if *greedy {
                        for n in (*min..=count).rev() {
                            if self.m_seq(t, rest, pos + n, caps, k) {
                                return true;
                            }
                        }
                    } else {
                        for n in *min..=count {
                            if self.m_seq(t, rest, pos + n, caps, k) {
                                return true;
                            }
                        }
                    }
                    false
                } else {
                    self.rep(t, inner, *min, *max, *greedy, 0, pos, rest, caps, k)
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn rep(&self, t: &[char], node: &Node, min: usize, max: usize, greedy: bool, count: usize, pos: usize, rest: &[Node], caps: &mut Caps, k: K) -> bool {
        let one = std::slice::from_ref(node);
        if greedy {
            if count < max {
                let mut cont = |p: usize, caps: &mut Caps| {
                    if p == pos && count >= min {
                        return false; // an empty iteration ends the loop
                    }
                    self.rep(t, node, min, max, greedy, count + 1, p, rest, caps, k)
                };
                if self.m_seq(t, one, pos, caps, &mut cont) {
                    return true;
                }
            }
            count >= min && self.m_seq(t, rest, pos, caps, k)
        } else {
            if count >= min && self.m_seq(t, rest, pos, caps, k) {
                return true;
            }
            if count < max {
                let mut cont = |p: usize, caps: &mut Caps| {
                    if p == pos && count >= min {
                        return false;
                    }
                    self.rep(t, node, min, max, greedy, count + 1, p, rest, caps, k)
                };
                return self.m_seq(t, one, pos, caps, &mut cont);
            }
            false
        }
    }

    /// A match starting exactly at `pos`.
    fn match_here(&self, t: &[char], pos: usize) -> Option<Caps> {
        let mut caps: Caps = vec![None; self.ncaps + 1];
        let mut end = None;
        let ok = self.m_alts(t, &self.alts, pos, &mut caps, &mut |p, _| {
            end = Some(p);
            true
        });
        if ok {
            caps[0] = Some((pos, end.unwrap()));
            Some(caps)
        } else {
            None
        }
    }

    /// First match at or after `from` (char index).
    pub fn exec_from(&self, t: &[char], from: usize) -> Option<Captures> {
        for s in from..=t.len() {
            if let Some(groups) = self.match_here(t, s) {
                return Some(Captures { text: t.to_vec(), groups });
            }
        }
        None
    }

    /// First match in `s`.
    pub fn exec(&self, s: &str) -> Option<Captures> {
        let t: Vec<char> = s.chars().collect();
        self.exec_from(&t, 0)
    }

    /// `regex.test(s)` (from the start of the string).
    pub fn test(&self, s: &str) -> bool {
        self.exec(s).is_some()
    }

    /// Every match, as a global `exec` loop / `matchAll` would give them.
    pub fn exec_all(&self, s: &str) -> Vec<Captures> {
        let t: Vec<char> = s.chars().collect();
        let mut out = Vec::new();
        let mut at = 0;
        while at <= t.len() {
            let Some(groups) = (at..=t.len()).find_map(|p| self.match_here(&t, p)) else {
                break;
            };
            let (a, b) = groups[0].unwrap();
            at = if b == a { b + 1 } else { b };
            out.push(Captures { text: t.clone(), groups });
        }
        out
    }

    /// `s.replace(regex, fn)`: every match when the regex is global, else the first.
    pub fn replace_fn(&self, s: &str, mut f: impl FnMut(&Captures) -> String) -> String {
        let t: Vec<char> = s.chars().collect();
        let matches = if self.global { self.exec_all(s) } else { self.exec_from(&t, 0).into_iter().collect() };
        let mut out = String::new();
        let mut last = 0;
        for m in &matches {
            out.extend(&t[last..m.start()]);
            out.push_str(&f(m));
            last = m.end();
        }
        out.extend(&t[last..]);
        out
    }

    /// `s.replace(regex, replacementString)` with `$&`, `$1`, `$$`, `` $` ``, `$'` patterns.
    pub fn replace(&self, s: &str, repl: &str) -> String {
        let ncaps = self.ncaps;
        self.replace_fn(s, |m| expand(repl, m, ncaps))
    }

    /// `s.split(regex)`.
    pub fn split(&self, s: &str) -> Vec<String> {
        let t: Vec<char> = s.chars().collect();
        let size = t.len();
        if size == 0 {
            return if self.match_here(&t, 0).is_some() { vec![] } else { vec![String::new()] };
        }
        let mut out = Vec::new();
        let mut p = 0;
        let mut q = p;
        while q < size {
            match self.match_here(&t, q) {
                None => q += 1,
                Some(groups) => {
                    let e = groups[0].unwrap().1;
                    if e == p {
                        q += 1;
                    } else {
                        out.push(t[p..q].iter().collect());
                        for g in groups.iter().skip(1) {
                            out.push(g.map(|(a, b)| t[a..b].iter().collect()).unwrap_or_default());
                        }
                        p = e;
                        q = p;
                    }
                }
            }
        }
        out.push(t[p..].iter().collect());
        out
    }
}

/// GetSubstitution for a replacement string.
fn expand(repl: &str, m: &Captures, ncaps: usize) -> String {
    let r: Vec<char> = repl.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < r.len() {
        if r[i] == '$' && i + 1 < r.len() {
            let n = r[i + 1];
            match n {
                '$' => {
                    out.push('$');
                    i += 2;
                    continue;
                }
                '&' => {
                    out.push_str(&m.str(0));
                    i += 2;
                    continue;
                }
                '`' => {
                    out.extend(&m.text[..m.start()]);
                    i += 2;
                    continue;
                }
                '\'' => {
                    out.extend(&m.text[m.end()..]);
                    i += 2;
                    continue;
                }
                d if d.is_ascii_digit() => {
                    // Two digits when that names a group, else one.
                    let d1 = d.to_digit(10).unwrap() as usize;
                    if let Some(d2) = r.get(i + 2).and_then(|c| c.to_digit(10)) {
                        let nn = d1 * 10 + d2 as usize;
                        if nn >= 1 && nn <= ncaps {
                            out.push_str(&m.str(nn));
                            i += 3;
                            continue;
                        }
                    }
                    if d1 >= 1 && d1 <= ncaps {
                        out.push_str(&m.str(d1));
                        i += 2;
                        continue;
                    }
                }
                _ => {}
            }
        }
        out.push(r[i]);
        i += 1;
    }
    out
}

/// `s.replace(pattern, replacement)` with a string pattern: the first occurrence, with `$`
/// patterns in the replacement expanded as JavaScript does.
pub fn replace_first_str(s: &str, pattern: &str, repl: &str) -> String {
    let Some(at) = s.find(pattern) else {
        return s.to_string();
    };
    let before: Vec<char> = s[..at].chars().collect();
    let matched: Vec<char> = pattern.chars().collect();
    let mut text = before.clone();
    text.extend(&matched);
    text.extend(s[at + pattern.len()..].chars());
    let start = before.len();
    let m = Captures { text, groups: vec![Some((start, start + matched.len()))] };
    let mut out = String::with_capacity(s.len() + repl.len());
    out.push_str(&s[..at]);
    if repl.contains('$') {
        out.push_str(&expand(repl, &m, 0));
    } else {
        out.push_str(repl);
    }
    out.push_str(&s[at + pattern.len()..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn basics() {
        let re = Regex::new(r"Level up (.+?) \((.+?)\)", "");
        let m = re.exec("Level up {1}{W} (x (y) z) tail").unwrap();
        assert_eq!(m.str(1), "{1}{W}");
        assert_eq!(m.str(2), "x (y");
        assert_eq!(Regex::new(r"\s+", "").split("a  b\tc"), vec!["a", "b", "c"]);
        assert_eq!(Regex::new(r"\s+", "").split(""), vec![""]);
        assert_eq!(Regex::new(r"(\d)", "g").replace("a1b2", "[$1$$]"), "a[1$]b[2$]");
        assert_eq!(Regex::new("{Q}", "g").replace("{Q}x{Q}", "{untap}"), "{untap}x{untap}");
        assert_eq!(Regex::new("L", "gi").replace("lLx", ""), "x");
        assert!(Regex::new(r"\bPip\b", "").test("Red Pip"));
        assert!(!Regex::new(r"\bPip\b", "").test("Pipeline"));
    }

    #[test]
    fn lookahead_and_any() {
        let re = Regex::new(r#"(?:\((?:.*?)\)|[^"\n]+(?= — ))"#, "g");
        let out = re.replace_fn("Landfall — Whenever (a) b", |m| format!("<{}>", m.str(0)));
        assert_eq!(out, "<Landfall> — Whenever <(a)> b");
        let re = Regex::new(r"([IVX, ]+)\s+—\s+([^]+?)(?=(?:\n[IVX, ]+\s+—|$))", "g");
        let all = re.exec_all("I — One.\nII, III — Two\nthree.");
        assert_eq!(all.len(), 2);
        assert_eq!(all[1].str(2), "Two\nthree.");
    }

    #[test]
    fn string_replace_dollars() {
        assert_eq!(replace_first_str("a b a", "a", "[$&]"), "[a] b a");
        assert_eq!(replace_first_str("xay", "a", "$'"), "xyy");
        assert_eq!(replace_first_str("xay", "a", "$1"), "x$1y");
        assert_eq!(replace_first_str("xay", "q", "z"), "xay");
    }

    #[test]
    fn split_with_groups_and_dotall() {
        assert_eq!(Regex::new(r"(,)", "").split("a,b"), vec!["a", ",", "b"]);
        let re = Regex::new(r"(.*?)(Station \([^)]+\))", "s");
        let m = re.exec("Pre\ntext Station (r) rest").unwrap();
        assert_eq!(m.str(1), "Pre\ntext ");
        let re = Regex::new(r"(.*?)(Station \([^)]+\))", "");
        let m = re.exec("Pre\ntext Station (r) rest").unwrap();
        assert_eq!(m.str(1), "text ");
    }
}
