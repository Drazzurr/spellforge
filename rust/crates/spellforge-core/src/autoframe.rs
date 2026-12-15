//! Auto-frame: a card's frame layers from its colours and type line, for the 21 frame styles of
//! Card Conjurer's "Automatically update frame" menu (same layers, order, masks and bounds).
//! Port of engine/catalog/auto-frame.js; rust/tools/diff-autoframe.mjs checks both give the same.
//!
//! Styles are stored per card in `card.sfAutoFrame` with Card Conjurer's own option values
//! ('M15Regular-1', 'Borderless', 'M15BoxTopper', 'FullArtNew', ...; 'false' = off).

use crate::js;
use serde_json::{json, Map, Value};

// ------------------------------------------------------------------------------------ names

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Names {
    Basic,
    Enchantment,
    Japan,
}

fn color_name(c: &str) -> Option<&'static str> {
    Some(match c {
        "W" => "White",
        "U" => "Blue",
        "B" => "Black",
        "R" => "Red",
        "G" => "Green",
        "M" => "Multicolored",
        "A" => "Artifact",
        "L" => "Land",
        "C" => "Colorless",
        "V" => "Vehicle",
        _ => return None,
    })
}

impl Names {
    /// The colour name for a letter code, or "undefined" (as a JS template prints a missing name).
    fn lookup(self, key: &str) -> String {
        if let Some(n) = color_name(key) {
            return n.to_string();
        }
        let ch: Vec<char> = key.chars().collect();
        if ch.len() == 2 {
            let first = ch[0].to_string();
            if ch[1] == 'L' && "WUBRGM".contains(ch[0]) {
                return format!("{} Land", color_name(&first).unwrap());
            }
            if self != Names::Basic && self != Names::Japan && ch[1] == 'E' && "WUBRGMA".contains(ch[0]) {
                return format!("{} Enchantment", color_name(&first).unwrap());
            }
        }
        if self == Names::Japan && key == "bAlt" {
            return "Black (Alt)".into();
        }
        "undefined".into()
    }
}

// ------------------------------------------------------------------------------------ bounds

/// A bounds object with its keys in the order of the literal it comes from.
#[derive(Clone, Copy, Debug)]
enum Bx {
    /// { height, width, x, y }
    Hw(f64, f64, f64, f64),
    /// { x, y, width, height }
    Xy(f64, f64, f64, f64),
}

impl Bx {
    fn to_value(self) -> Value {
        let mut m = Map::new();
        match self {
            Bx::Hw(h, w, x, y) => {
                m.insert("height".into(), js::num(h));
                m.insert("width".into(), js::num(w));
                m.insert("x".into(), js::num(x));
                m.insert("y".into(), js::num(y));
            }
            Bx::Xy(x, y, w, h) => {
                m.insert("x".into(), js::num(x));
                m.insert("y".into(), js::num(y));
                m.insert("width".into(), js::num(w));
                m.insert("height".into(), js::num(h));
            }
        }
        Value::Object(m)
    }
}

const COVER: Bx = Bx::Hw(0.0177, 0.9214, 0.0394, 0.0277);
const CROWN: Bx = Bx::Hw(0.1667, 0.9454, 0.0274, 0.0191);
const FLOATING_CROWN: Bx = Bx::Hw(0.1024, 0.9387, 0.0307, 0.0191);
const INNER_CROWN: Bx = Bx::Hw(0.0239, 0.672, 0.164, 0.0239);
const PT: Bx = Bx::Hw(0.0733, 0.188, 0.7573, 0.8848);
const PT_XY: Bx = Bx::Xy(0.7573, 0.8848, 0.188, 0.0733);
const STAMP: Bx = Bx::Hw(0.0486, 0.1494, 0.4254, 0.9005);

#[derive(Default, Clone, Copy)]
struct FamilyBounds {
    cover: Option<Bx>,
    crown: Option<Bx>,
    inner_crown: Option<Bx>,
    pt: Option<Bx>,
    stamp: Option<Bx>,
    plain_stamp: Option<Bx>,
}

// ------------------------------------------------------------------------------------ families

/// Frame families: how a colour letter and a part become an image path, a mask and bounds.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Family {
    M15,
    M15New,
    M15Eighth,
    M15EighthUB,
    Borderless,
    Eighth,
    ExtendedArt,
    UB,
    Circuit,
    Etched,
    Phyrexian,
    Seventh,
    JapanShowcase,
    Vault,
    Adventure,
    Omen,
    Prepare,
}

fn lc(s: &str) -> String {
    s.to_lowercase()
}
fn has_land(l: &str) -> bool {
    l.contains('L') && l.chars().count() > 1
}
fn first(l: &str) -> String {
    l.chars().next().map(String::from).unwrap_or_default()
}
fn land_to_color(l: &str, cond: bool) -> String {
    if cond && has_land(l) {
        first(l)
    } else {
        l.to_string()
    }
}

/// Part of a layer: None = the frame itself (JS `false`).
type Part<'a> = Option<&'a str>;

struct Adapted {
    letter: String,
    style: Option<String>,
    name_key: Option<String>,
}

fn adapted(letter: String) -> Adapted {
    Adapted { letter, style: None, name_key: None }
}

impl Family {
    pub fn from_id(id: &str) -> Option<Family> {
        use Family::*;
        Some(match id {
            "M15" => M15,
            "M15New" => M15New,
            "M15Eighth" => M15Eighth,
            "M15EighthUB" => M15EighthUB,
            "Borderless" => Borderless,
            "Eighth" => Eighth,
            "ExtendedArt" => ExtendedArt,
            "UB" => UB,
            "Circuit" => Circuit,
            "Etched" => Etched,
            "Phyrexian" => Phyrexian,
            "Seventh" => Seventh,
            "JapanShowcase" => JapanShowcase,
            "Vault" => Vault,
            "Adventure" => Adventure,
            "Omen" => Omen,
            "Prepare" => Prepare,
            _ => return None,
        })
    }

    pub fn id(self) -> &'static str {
        use Family::*;
        match self {
            M15 => "M15",
            M15New => "M15New",
            M15Eighth => "M15Eighth",
            M15EighthUB => "M15EighthUB",
            Borderless => "Borderless",
            Eighth => "Eighth",
            ExtendedArt => "ExtendedArt",
            UB => "UB",
            Circuit => "Circuit",
            Etched => "Etched",
            Phyrexian => "Phyrexian",
            Seventh => "Seventh",
            JapanShowcase => "JapanShowcase",
            Vault => "Vault",
            Adventure => "Adventure",
            Omen => "Omen",
            Prepare => "Prepare",
        }
    }

    fn names(self) -> Names {
        use Family::*;
        match self {
            M15New | M15EighthUB | UB => Names::Enchantment,
            JapanShowcase => Names::Japan,
            _ => Names::Basic,
        }
    }

    fn base(self) -> &'static str {
        use Family::*;
        match self {
            M15 | M15New | UB => "/img/frames/m15/",
            M15Eighth | M15EighthUB | Borderless | ExtendedArt | Circuit => "/img/frames/",
            Eighth => "/img/frames/8th/",
            Etched => "/img/frames/etched/",
            Phyrexian => "/img/frames/m15/praetors/",
            Seventh => "/img/frames/seventh/",
            JapanShowcase => "/img/frames/m15/japanShowcase/",
            Vault => "/img/frames/vault/",
            Adventure => "/img/frames/adventure/",
            Omen => "/img/frames/omen/",
            Prepare => "/img/frames/prepare/",
        }
    }

    fn bounds(self) -> FamilyBounds {
        use Family::*;
        let mut b = FamilyBounds::default();
        match self {
            M15 => {
                b.cover = Some(COVER);
                b.crown = Some(CROWN);
                b.inner_crown = Some(INNER_CROWN);
                b.pt = Some(PT);
            }
            M15New => {
                b.cover = Some(Bx::Xy(0.0, 0.0, 1.0, 137.0 / 2814.0));
                b.crown = Some(Bx::Xy(44.0 / 2010.0, 53.0 / 2814.0, 1922.0 / 2010.0, 493.0 / 2814.0));
                b.inner_crown = Some(Bx::Xy(329.0 / 2010.0, 70.0 / 2814.0, 1353.0 / 2010.0, 64.0 / 2814.0));
                b.pt = Some(PT);
                b.stamp = Some(Bx::Xy(857.0 / 2015.0, 2534.0 / 2814.0, 299.0 / 2015.0, 137.0 / 2814.0));
            }
            M15Eighth => {
                b.cover = Some(COVER);
                b.crown = Some(CROWN);
                b.inner_crown = Some(INNER_CROWN);
                b.pt = Some(Bx::Xy(0.7573, 1901.0 / 2100.0, 0.188, 0.0733));
            }
            M15EighthUB => {
                b.cover = Some(COVER);
                b.crown = Some(CROWN);
                b.inner_crown = Some(INNER_CROWN);
                b.pt = Some(Bx::Hw(0.0733, 0.188, 0.7573, 1901.0 / 2100.0));
                b.stamp = Some(Bx::Xy(0.4254, 0.9005, 0.1494, 0.0486));
            }
            Borderless => {
                b.cover = Some(COVER);
                b.crown = Some(FLOATING_CROWN);
                b.pt = Some(Bx::Hw(140.0 / 2100.0, 274.0 / 1500.0, 1146.0 / 1500.0, 1861.0 / 2100.0));
                b.stamp = Some(STAMP);
            }
            Eighth => b.pt = Some(Bx::Xy(1461.0 / 2010.0, 2481.0 / 2814.0, 414.0 / 2010.0, 218.0 / 2814.0)),
            ExtendedArt => {
                b.cover = Some(COVER);
                b.crown = Some(FLOATING_CROWN);
                b.inner_crown = Some(INNER_CROWN);
                b.pt = Some(PT);
            }
            UB => {
                b.cover = Some(COVER);
                b.crown = Some(CROWN);
                b.inner_crown = Some(INNER_CROWN);
                b.pt = Some(PT);
                b.stamp = Some(STAMP);
            }
            Circuit => {
                b.cover = Some(COVER);
                b.crown = Some(CROWN);
                b.pt = Some(PT);
            }
            Etched => {
                b.cover = Some(COVER);
                b.crown = Some(Bx::Xy(0.0307, 0.0191, 0.9387, 0.092));
                b.pt = Some(PT);
                b.stamp = Some(Bx::Xy(0.42, 0.9062, 0.16, 0.0453));
            }
            Phyrexian => {
                b.cover = Some(COVER);
                b.crown = Some(Bx::Xy(0.0, 0.0, 1.0, 0.0476));
                b.pt = Some(Bx::Xy(0.746, 0.8858, 0.212, 0.0772));
            }
            Seventh => {}
            JapanShowcase => {
                b.cover = Some(COVER);
                b.crown = Some(CROWN);
                b.pt = Some(Bx::Xy(0.7771, 0.8876, 0.172, 0.0593));
                b.stamp = Some(Bx::Xy(877.0 / 2010.0, 2537.0 / 2814.0, 0.1264, 0.0452));
            }
            Vault => {
                b.crown = Some(Bx::Xy(-88.0 / 2010.0, -80.0 / 2814.0, 2187.0 / 2010.0, 2975.0 / 2814.0));
                b.cover = Some(COVER);
                b.pt = Some(Bx::Xy(0.0, 0.0, 1.0, 1.0));
                b.stamp = Some(Bx::Xy(835.0 / 2010.0, 2507.0 / 2814.0, 341.0 / 2010.0, 151.0 / 2814.0));
                b.plain_stamp = Some(Bx::Xy(917.0 / 2010.0, 2563.0 / 2814.0, 0.0894, 0.032));
            }
            Adventure => {
                b.cover = Some(COVER);
                b.crown = Some(CROWN);
                b.inner_crown = Some(INNER_CROWN);
                b.pt = Some(PT_XY);
            }
            Omen | Prepare => {
                b.cover = Some(COVER);
                b.crown = Some(CROWN);
                b.pt = Some(PT_XY);
            }
        }
        b
    }

    /// Image path of a part, relative to the family's base folder.
    fn file(self, l: &str, part: Part, style: &str, extra: bool) -> String {
        use Family::*;
        let p = part.unwrap_or("");
        match self {
            M15 => match p {
                "Crown" => format!("crowns/m15Crown{l}.png"),
                "Inner Crown" => format!("innerCrowns/m15InnerCrown{l}{style}.png"),
                "PT" => format!("regular/m15PT{l}.png"),
                _ => {
                    let name = if style == "snow" {
                        lc(l)
                    } else if has_land(l) {
                        format!("l{}", lc(&first(l)))
                    } else {
                        format!("m15Frame{l}")
                    };
                    format!("{}/{}{}.png", lc(style), name, if style == "Nyx" { "Nyx" } else { "" })
                }
            },
            M15New => {
                let ll = lc(l);
                match p {
                    "Crown" => format!("{}crowns/new/{ll}.png", if style == "ub" { "ub/" } else { "" }),
                    "Inner Crown" => format!("innerCrowns/new/{}/{ll}.png", lc(style)),
                    "Stamp" if style == "ub" => format!("new/ub/stamp/{ll}.png"),
                    "PT" => {
                        if style == "ub" {
                            format!("ub/pt/{ll}.png")
                        } else {
                            format!("regular/m15PT{l}.png")
                        }
                    }
                    _ => format!("new/{}{ll}.png", if style != "regular" { format!("{}/", lc(style)) } else { String::new() }),
                }
            }
            M15Eighth => match p {
                "Crown" => format!("m15/crowns/m15Crown{l}.png"),
                "Inner Crown" => format!("m15/innerCrowns/m15InnerCrown{l}{style}.png"),
                "PT" => format!("m15/regular/m15PT{l}.png"),
                _ => format!("custom/m15-eighth/{}/{}.png", lc(style), lc(l)),
            },
            M15EighthUB => match p {
                "Crown" => format!("m15/ub/crowns/m15Crown{l}.png"),
                "Inner Crown" => format!("m15/innerCrowns/m15InnerCrown{l}{style}UB.png"),
                "PT" => format!("m15/ub/pt/{l}.png"),
                "Stamp" => format!("custom/m15-eighth/ub/stamp/{}.png", if l.chars().count() > 1 { "m".to_string() } else { lc(l) }),
                _ => format!("custom/m15-eighth/ub/{}.png", lc(l)),
            },
            Borderless => match p {
                "Crown" => {
                    if extra {
                        format!("m15/ub/crowns/floating/{}.png", lc(l))
                    } else {
                        format!("m15/crowns/m15Crown{l}Floating.png")
                    }
                }
                "PT" => format!("m15/borderless/pt/{}.png", lc(l)),
                "Stamp" if extra => format!("m15/ub/regular/stamp/{}.png", lc(l)),
                _ => format!("m15/borderless/m15GenericShowcaseFrame{l}.png"),
            },
            Eighth => match p {
                "PT" => format!("pt/{}.png", lc(l)),
                _ if style == "Nyx" => format!("nyx/{}.png", lc(l)),
                _ => format!("{}.png", lc(l)),
            },
            ExtendedArt => match p {
                "Crown" => format!("m15/crowns/m15Crown{l}Floating.png"),
                "Inner Crown" => format!("m15/innerCrowns/m15InnerCrown{l}{style}.png"),
                "PT" => format!("m15/regular/m15PT{l}.png"),
                _ if style != "regular" => format!("extended/{}/{}/{}.png", if extra { "shorter" } else { "regular" }, lc(style), lc(l)),
                _ => {
                    if extra {
                        format!("m15/boxTopper/short/{}.png", lc(l))
                    } else {
                        format!("m15/boxTopper/m15BoxTopperFrame{l}.png")
                    }
                }
            },
            UB => match p {
                "Crown" => format!("ub/crowns/m15Crown{l}.png"),
                "Inner Crown" => format!("innerCrowns/m15InnerCrown{l}{style}UB.png"),
                "Stamp" => format!("ub/regular/stamp/{}.png", lc(l)),
                "PT" => format!("ub/pt/{}.png", lc(if l == "L" { "C" } else { l })),
                _ => format!("ub/regular/{}.png", lc(l)),
            },
            Circuit => match p {
                "Crown" => format!("m15/ub/crowns/m15Crown{l}.png"),
                "PT" => format!("m15/ub/pt/{}.png", lc(l)),
                _ => format!("custom/circuit/{}.png", lc(l)),
            },
            Etched => match p {
                "Crown" => format!("regular/crowns/{l}.png"),
                "PT" => format!("regular/pt/{l}.png"),
                "Stamp" => format!("regular/holo/{l}.png"),
                _ => format!("regular/{}.png", lc(l)),
            },
            Phyrexian => match p {
                "Crown" => format!("{}Crown.png", lc(l)),
                "PT" => format!("{}pt.png", lc(l)),
                _ => format!("{}.png", lc(l)),
            },
            Seventh => format!("regular/{}.png", lc(l)),
            JapanShowcase => {
                let c = if l == "bAlt" { "bAlt".to_string() } else { lc(l) };
                match p {
                    "PT" => format!("pt/{c}.png"),
                    "Stamp" => format!("stamp/{c}.png"),
                    _ if l == "L" => "Land.png".into(),
                    _ => format!("{c}.png"),
                }
            }
            Vault => {
                let c = lc(l);
                match p {
                    "Crown" => format!("crown/{c}.png"),
                    "PT" => format!("pt/{c}.png"),
                    "Stamp" => format!("stamp/{c}.png"),
                    "Plain Stamp" => "../m15/holoStamps/stamp.png".into(),
                    _ => format!("{c}.png"),
                }
            }
            Adventure => match p {
                "Crown" => format!("../m15/crowns/m15Crown{l}.png"),
                "Inner Crown" => format!("../m15/innerCrowns/m15InnerCrown{l}{style}.png"),
                "PT" => format!("../m15/regular/m15PT{l}.png"),
                _ if style == "Nyx" && l != "L" => format!("nyx/{}.png", lc(l)),
                _ => format!("regular/{}.png", lc(l)),
            },
            Omen | Prepare => match p {
                "Crown" => format!("../m15/crowns/m15Crown{l}.png"),
                "PT" => format!("../m15/regular/m15PT{l}.png"),
                // (These families check a lower-case "nyx" style, which the builder never passes.)
                _ if style == "nyx" => format!("nyx/{}.png", lc(l)),
                _ => format!("regular/{}.png", lc(l)),
            },
        }
    }

    /// Mask path of a part (relative to the base), or None when the family has no such mask.
    fn mask(self, part: &str, extra: bool) -> Option<String> {
        use Family::*;
        Some(match self {
            M15 | UB => format!("regular/m15Mask{part}.png"),
            M15New => format!("new/{}.png", lc(part)),
            M15Eighth | M15EighthUB => {
                if lc(part) == "border" || lc(part) == "frame" {
                    format!("custom/m15-eighth/regular/{part}.png")
                } else {
                    format!("m15/regular/m15Mask{part}.png")
                }
            }
            Borderless | Circuit => format!("m15/regular/m15Mask{part}.png"),
            Eighth => format!("{}.png", lc(part)),
            ExtendedArt => {
                if part == "Title Cutout" {
                    if extra {
                        "extended/shorter/titleCutout.png".into()
                    } else {
                        "m15/boxTopper/m15BoxTopperTitleCutout.png".into()
                    }
                } else if extra && ["Frame", "Rules", "Type", "Pinline"].contains(&part) {
                    format!("m15/boxTopper/short/{}{}", lc(part).replacen("rules", "text", 1), if part == "Type" { ".png" } else { ".svg" })
                } else {
                    format!("m15/regular/m15Mask{part}.png")
                }
            }
            Etched => {
                if part == "Pinline" {
                    return None;
                }
                format!("regular/{}.svg", lc(part))
            }
            Phyrexian => match part {
                "Pinline" => "pinline.png".into(),
                "Rules" => "text.svg".into(),
                "Frame" => "frame.svg".into(),
                "Border" => "border.png".into(),
                "Title" | "Type" => format!("../regular/m15Mask{part}.png"),
                _ => format!("{}.svg", lc(part)),
            },
            Seventh => {
                if part == "Textbox Pinline" {
                    "regular/trim.svg".into()
                } else {
                    format!("regular/{}.svg", lc(part))
                }
            }
            JapanShowcase => match part {
                "Pinline" => "mask/MaskPinline.png".into(),
                "Title" => "mask/MaskTitle.png".into(),
                "Type" => "mask/MaskType.png".into(),
                "Rules" => "mask/MaskBottom.png".into(),
                "Border Pinline" => "mask/MaskBottomPinline.png".into(),
                "Border" => "mask/MaskBottom.png".into(),
                "Frame" => "border.png".into(),
                "PT Box Pinline" => "mask/MaskPtBoxPinline.png".into(),
                _ => format!("mask/Mask{part}.png"),
            },
            Vault => match part {
                "Pinline" => "masks/maskPinlines.png".into(),
                "Title" => "masks/maskTitle.png".into(),
                "Type" => "masks/maskType.png".into(),
                "Rules" => "masks/maskRules.png".into(),
                "Text Boxes" => "masks/maskTextBoxes.png".into(),
                "Frame" => "masks/maskFrame.png".into(),
                "Borderless" => "masks/maskBorderless.png".into(),
                "Bottom Frame" => "masks/maskBottomFrame.png".into(),
                "Bottom Frame No Border" => "masks/maskBottomFrameNoBorder.png".into(),
                "No Border" => "masks/maskNoBorder.png".into(),
                "Border" => "masks/maskBorder.png".into(),
                _ => format!("masks/mask{part}.png"),
            },
            Adventure => match part {
                "Pinline" => "regular/pinline.svg".into(),
                "Title" => "../m15/regular/m15MaskTitle.png".into(),
                "Type" => "../m15/regular/m15MaskType.png".into(),
                "Rules" => "regular/book.svg".into(),
                "Rules (Left)" => "regular/bookLeft.png".into(),
                "Rules (Left, Multicolor)" => "regular/bookLeftMulticolor.png".into(),
                "Rules (Right)" => "regular/bookRight.png".into(),
                "Rules (Right, Multicolor)" => "regular/bookRightMulticolor.png".into(),
                "Frame" => "regular/maskFrame.png".into(),
                "Border" => "../m15/regular/m15MaskBorder.png".into(),
                _ => return None,
            },
            Omen => match part {
                "Pinline" => "regular/pinline.png".into(),
                "Title" => "../m15/regular/m15MaskTitle.png".into(),
                "Type" => "../m15/regular/m15MaskType.png".into(),
                "Rules" => "regular/rules.png".into(),
                "Frame" => "regular/maskFrame.png".into(),
                "Rules (Right Half)" => "regular/rulesRight.png".into(),
                "Omen" => "regular/omen.png".into(),
                "Omen (Right Half)" => "regular/omenRight.png".into(),
                "Omen Type/Title" => "regular/omenTypeTitle.png".into(),
                "Border" => "../m15/regular/m15MaskBorder.png".into(),
                _ => return None,
            },
            Prepare => match part {
                "Pinline" => "regular/pinline.png".into(),
                "Title" => "../m15/regular/m15MaskTitle.png".into(),
                "Type" => "../m15/regular/m15MaskType.png".into(),
                "Rules" => "regular/rules.png".into(),
                "Frame" => "regular/frame.png".into(),
                "Rules (Right Half)" => "regular/rulesRight.png".into(),
                "Prepare Spell" => "regular/prepare.png".into(),
                "Prepare Spell (Right Half)" => "regular/prepareRight.png".into(),
                "Prepare Spell Pinline" => "regular/preparePinline.png".into(),
                "Prepare Spell Type/Title" => "regular/prepareTypeTitle.png".into(),
                "Border" => "../m15/regular/m15MaskBorder.png".into(),
                _ => return None,
            },
        })
    }

    /// Letter / style adjustments a family makes before building a part.
    fn adapt(self, l: &str, part: Part, style: &str) -> Adapted {
        use Family::*;
        match self {
            M15 | M15Eighth => {
                if matches!(part, Some("Crown") | Some("Inner Crown")) && has_land(l) {
                    adapted(first(l))
                } else if l == "L" && style == "Nyx" {
                    Adapted { letter: l.into(), style: Some("regular".into()), name_key: None }
                } else {
                    adapted(l.into())
                }
            }
            M15New => {
                let mut ll: Vec<char> = l.chars().collect();
                let mut st = style.to_string();
                if st == "ubnyx" {
                    ll.push('E');
                    st = if part == Some("Inner Crown") { "nyx".into() } else { "ub".into() };
                }
                if ll.len() == 2 {
                    ll = vec![ll[1], ll[0]];
                }
                let flips = matches!(part, Some("Crown") | Some("PT")) || part.is_some_and(|p| p.contains("Stamp"));
                if flips && (ll.contains(&'L') || ll.contains(&'E')) && ll.len() > 1 {
                    ll = vec![ll[1]];
                }
                let letter: String = ll.iter().collect();
                let name_key: String = ll.iter().rev().collect();
                Adapted { letter, style: Some(st), name_key: Some(name_key) }
            }
            M15EighthUB => {
                let ll = if style == "Nyx" { format!("{l}E") } else { l.to_string() };
                let letter = if (ll.contains('L') || ll.contains('E')) && ll.chars().count() > 1 { first(&ll) } else { ll };
                adapted(letter)
            }
            Borderless | ExtendedArt | Circuit | Etched | Phyrexian => adapted(land_to_color(l, true)),
            Eighth => adapted(land_to_color(l, part == Some("PT") || style == "Nyx")),
            UB => {
                let mut ll = if l == "C" { "L".to_string() } else { l.to_string() };
                if style == "Nyx" {
                    ll.push('E');
                }
                let letter = if (ll.contains('L') || ll.contains('E')) && ll.chars().count() > 1 { first(&ll) } else { ll };
                adapted(letter)
            }
            Seventh => adapted(match l {
                "V" => "A".into(),
                "ML" => "L".into(),
                _ => l.into(),
            }),
            JapanShowcase | Vault | Adventure | Omen | Prepare => {
                if has_land(l) && part.is_some() {
                    adapted(first(l))
                } else if l == "V" {
                    adapted("A".into())
                } else {
                    adapted(l.into())
                }
            }
        }
    }
}

fn layer(name: String, src: String, masks: Vec<Value>, bounds: Option<Bx>) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("name".into(), Value::String(name));
    m.insert("src".into(), Value::String(src));
    m.insert("masks".into(), Value::Array(masks));
    if let Some(b) = bounds {
        m.insert("bounds".into(), b.to_value());
    }
    m
}

fn mask_entry(src: String, name: &str) -> Value {
    json!({ "src": src, "name": name })
}

/// One layer of a family: the frame image for `letter`, cut by `part` (a mask name), or one of
/// the special parts ('Crown', 'Inner Crown', 'PT', 'Stamp', 'Plain Stamp', 'Stamp Pinline',
/// 'Crown Border Cover', 'Omen', 'Omen (Right Half)'). None when the family has no such mask.
/// `style` "false" stands for JavaScript's `false` look (prints the same in every path).
pub fn family_layer(family: Family, letter0: &str, part: Part, right_half: bool, style0: &str, extra: bool) -> Option<Value> {
    let l0 = letter0.to_uppercase();
    let a = family.adapt(&l0, part, style0);
    let l = if a.letter.is_empty() { l0.clone() } else { a.letter };
    let style = a.style.unwrap_or_else(|| style0.to_string());
    let name = family.names().lookup(a.name_key.as_deref().filter(|k| !k.is_empty()).unwrap_or(&l));
    let b = family.bounds();
    let base = family.base();
    let src = |p: Part, letter: &str| format!("{base}{}", family.file(letter, p, &style, extra));
    let half = |mut m: Map<String, Value>| {
        if right_half {
            if let Some(Value::Array(masks)) = m.get_mut("masks") {
                masks.push(mask_entry("/img/frames/maskRightHalf.png".into(), "Right Half"));
            }
        }
        Value::Object(m)
    };
    Some(match part {
        Some("Crown Border Cover") => Value::Object(layer("Legend Crown Border Cover".into(), "/img/black.png".into(), vec![], Some(b.cover.unwrap_or(COVER)))),
        Some("Crown") => half(layer(format!("{name} Legend Crown"), src(part, &l), vec![], b.crown)),
        Some("Inner Crown") => half(layer(format!("{name} Inner Crown ({style})"), src(part, &l), vec![], b.inner_crown)),
        Some("Stamp") => {
            let stamp_letter = if family == Family::M15EighthUB && !extra && l.chars().count() > 1 { "m".to_string() } else { l.clone() };
            half(layer(format!("{name} Holo Stamp"), src(part, &stamp_letter), vec![], b.stamp))
        }
        Some("Plain Stamp") => Value::Object(layer("Plain Holo Stamp".into(), src(part, &l), vec![], b.plain_stamp)),
        Some("Stamp Pinline") => half(layer(
            format!("{name} Stamp"),
            format!("{base}custom/m15-eighth/ub/stamp/{}.png", lc(&l)),
            vec![mask_entry(format!("{base}custom/m15-eighth/ub/stamp/pinline.png"), "Pinline")],
            b.stamp,
        )),
        Some("PT") => Value::Object(layer(format!("{name} Power/Toughness"), src(part, &l), vec![], b.pt)),
        Some(p @ ("Omen" | "Omen (Right Half)")) => {
            let m = family.mask(p, extra)?;
            Value::Object(layer(format!("{name} Frame"), src(None, &l), vec![mask_entry(format!("{base}{m}"), p)], Some(Bx::Xy(0.0, 0.0, 1.0, 1.0))))
        }
        None => {
            let mut m = Map::new();
            m.insert("name".into(), Value::String(format!("{name} Frame")));
            m.insert("src".into(), Value::String(src(None, &l)));
            m.insert("masks".into(), Value::Array(vec![]));
            Value::Object(m)
        }
        Some(p) => {
            let mk = family.mask(p, extra)?;
            let mut m = Map::new();
            m.insert("name".into(), Value::String(format!("{name} Frame")));
            m.insert("src".into(), Value::String(src(None, &l)));
            m.insert("masks".into(), Value::Array(vec![mask_entry(format!("{base}{mk}"), p)]));
            half(m)
        }
    })
}

// ------------------------------------------------------------------------------------ the 21 styles

const KEEP_EXTENSION: &[&str] = &["Extension"];
const KEEP_UB: &[&str] = &["Extension", "Gray Holo Stamp", "Gold Holo Stamp"];
const KEEP_SEVENTH: &[&str] = &["Extension", "DCI Star"];

/// One auto-frame style (a `card.sfAutoFrame` value).
#[derive(Debug, Clone, Copy)]
pub struct Style {
    pub id: &'static str,
    pub label: &'static str,
    pub group: &'static str,
    pub family: Family,
    pub extra: Option<bool>,
    pub pack: Option<&'static str>,
    pub fixed_style: Option<&'static str>,
    pub crown: bool,
    pub pt: bool,
    pub stamp: bool,
    pub keep: &'static [&'static str],
}

macro_rules! style {
    ($id:literal, $label:literal, $group:literal, $fam:ident, extra: $extra:expr, pack: $pack:expr, fixed: $fixed:expr, $crown:literal, $pt:literal, $stamp:literal, $keep:expr) => {
        Style { id: $id, label: $label, group: $group, family: Family::$fam, extra: $extra, pack: $pack, fixed_style: $fixed, crown: $crown, pt: $pt, stamp: $stamp, keep: $keep }
    };
}

/// The styles, in the order of the JS table.
pub const STYLES: &[Style] = &[
    style!("M15Regular-1", "Regular", "Standard-3", M15, extra: None, pack: None, fixed: None, true, true, false, KEEP_EXTENSION),
    style!("M15BoxTopper", "Extended Art", "Showcase-5", ExtendedArt, extra: Some(false), pack: None, fixed: None, true, true, false, KEEP_EXTENSION),
    style!("M15ExtendedArtShort", "Extended Art (Shorter Textbox)", "Showcase-5", ExtendedArt, extra: Some(true), pack: None, fixed: None, true, true, false, KEEP_EXTENSION),
    style!("UB", "Universes Beyond", "Showcase-5", UB, extra: None, pack: None, fixed: None, true, true, true, KEEP_UB),
    style!("Etched", "Etched", "Showcase-5", Etched, extra: None, pack: None, fixed: None, true, true, true, KEEP_EXTENSION),
    style!("Borderless", "Borderless (Alt)", "Showcase-5", Borderless, extra: Some(false), pack: None, fixed: None, true, true, false, KEEP_EXTENSION),
    style!("BorderlessUB", "Borderless (Alt) (Universes Beyond)", "Showcase-5", Borderless, extra: Some(true), pack: Some("Borderless"), fixed: None, true, true, false, KEEP_UB),
    style!("Praetors", "Phyrexian", "Showcase-5", Phyrexian, extra: None, pack: None, fixed: Some("regular"), true, true, false, KEEP_EXTENSION),
    style!("8th", "Eighth Edition", "Misc-2", Eighth, extra: None, pack: None, fixed: None, false, true, false, KEEP_EXTENSION),
    style!("Seventh", "Seventh Edition", "Misc-2", Seventh, extra: None, pack: None, fixed: Some("regular"), false, false, false, KEEP_SEVENTH),
    style!("JapanShowcase", "Japan Showcase", "Showcase-5", JapanShowcase, extra: None, pack: None, fixed: None, false, true, true, KEEP_EXTENSION),
    style!("Vault", "Vault (BIG)", "Showcase-5", Vault, extra: None, pack: None, fixed: None, true, true, true, KEEP_EXTENSION),
    style!("Adventure", "Adventure", "Showcase-5", Adventure, extra: None, pack: None, fixed: None, true, true, false, KEEP_EXTENSION),
    style!("Omen", "Omen", "Showcase-5", Omen, extra: None, pack: None, fixed: None, true, true, false, KEEP_EXTENSION),
    style!("Prepare", "Prepare", "Standard-3", Prepare, extra: None, pack: None, fixed: None, true, true, false, KEEP_EXTENSION),
    style!("M15RegularNew", "Regular (Accurate)", "Accurate", M15New, extra: None, pack: None, fixed: None, true, true, false, KEEP_EXTENSION),
    style!("FullArtNew", "Full art (Accurate)", "Accurate", M15New, extra: None, pack: None, fixed: Some("fullart"), true, true, false, KEEP_EXTENSION),
    style!("UBNew", "Universes Beyond (Accurate)", "Accurate", M15New, extra: None, pack: None, fixed: Some("ub"), true, true, true, KEEP_UB),
    style!("Circuit", "Circuit", "Custom", Circuit, extra: None, pack: None, fixed: Some("regular"), true, true, false, KEEP_EXTENSION),
    style!("M15Eighth", "M15-Eighth", "Custom", M15Eighth, extra: None, pack: None, fixed: None, true, true, false, KEEP_EXTENSION),
    style!("M15EighthUB", "M15-Eighth Universes Beyond", "Custom", M15EighthUB, extra: None, pack: None, fixed: None, true, true, true, KEEP_UB),
];

/// Menu order of the styles.
const MENU_ORDER: &[&str] = &[
    "M15Regular-1",
    "M15BoxTopper",
    "M15ExtendedArtShort",
    "UB",
    "Etched",
    "Borderless",
    "BorderlessUB",
    "Praetors",
    "8th",
    "Seventh",
    "JapanShowcase",
    "Vault",
    "Adventure",
    "Omen",
    "Prepare",
    "M15RegularNew",
    "FullArtNew",
    "UBNew",
    "Circuit",
    "M15Eighth",
    "M15EighthUB",
];

pub fn style_by_id(id: &str) -> Option<&'static Style> {
    STYLES.iter().find(|s| s.id == id)
}

/// `frameStyleConfig`: { id, label, group, pack, family, supportsCrown, supportsPT, supportsStamp, keepNames } or null.
pub fn frame_style_config(style: &str) -> Value {
    let Some(s) = style_by_id(style) else { return Value::Null };
    json!({
        "id": s.id, "label": s.label, "group": s.group, "pack": s.pack.unwrap_or(s.id), "family": s.family.id(),
        "supportsCrown": s.crown, "supportsPT": s.pt, "supportsStamp": s.stamp, "keepNames": s.keep,
    })
}

/// Every style in the menu's order.
pub fn auto_frame_styles() -> Value {
    Value::Array(MENU_ORDER.iter().map(|id| frame_style_config(id)).collect())
}

/// True when a layer is one the style keeps when it rebuilds (by layer name).
pub fn kept_by_style(style: &str, layer: &Value) -> bool {
    let Some(s) = style_by_id(style) else { return false };
    match layer.get("name") {
        Some(Value::String(n)) => s.keep.iter().any(|k| n.contains(k)),
        _ => false,
    }
}

// ------------------------------------------------------------------------------------ colour rules

/// A JS slot that may be undefined, null or a string.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum Slot {
    #[default]
    Undef,
    Null,
    S(String),
}

impl Slot {
    fn truthy(&self) -> bool {
        matches!(self, Slot::S(s) if !s.is_empty())
    }
    fn str(&self) -> &str {
        match self {
            Slot::S(s) => s,
            Slot::Null => "null",
            Slot::Undef => "undefined",
        }
    }
    fn to_value(&self) -> Option<Value> {
        match self {
            Slot::Undef => None,
            Slot::Null => Some(Value::Null),
            Slot::S(s) => Some(Value::String(s.clone())),
        }
    }
}

/// Which frame colour goes to which part.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct FrameProps {
    pub pinline: Slot,
    pub pinline_right: Slot,
    pub rules: Slot,
    pub rules_right: Slot,
    pub type_title: Slot,
    pub pt: Slot,
    pub frame: Slot,
    pub frame_right: Slot,
}

impl FrameProps {
    pub fn to_value(&self) -> Value {
        let mut m = Map::new();
        for (k, v) in [
            ("pinline", &self.pinline),
            ("pinlineRight", &self.pinline_right),
            ("rules", &self.rules),
            ("rulesRight", &self.rules_right),
            ("typeTitle", &self.type_title),
            ("pt", &self.pt),
            ("frame", &self.frame),
            ("frameRight", &self.frame_right),
        ] {
            if let Some(x) = v.to_value() {
                m.insert(k.into(), x);
            }
        }
        Value::Object(m)
    }
}

const SWAPPED_PAIRS: &[&str] = &["UW", "BW", "RB", "GB", "BU", "RU", "GR", "WR", "WG", "UG"];

/// `frameProperties(colors, manaCost, typeLine, power, variant)`; variant: Borderless | Etched | Seventh.
pub fn frame_properties(colors0: &[String], mana_cost: &str, type_line: &str, power: bool, variant: Option<&str>) -> FrameProps {
    let mut colors: Vec<String> = colors0.iter().map(|c| c.to_uppercase()).collect();
    if colors.len() == 2 && SWAPPED_PAIRS.contains(&colors.join("").as_str()) {
        colors = vec![colors[1].clone(), colors[0].clone()];
    }
    let n = colors.len();
    let land = type_line.contains("Land");
    let artifact = type_line.contains("Artifact");
    let vehicle = type_line.contains("Vehicle");
    let hybrid = mana_cost.contains('/');
    let seventh = variant == Some("Seventh");
    let etched = variant == Some("Etched");
    let borderless = variant == Some("Borderless");
    let c = |i: usize| colors[i].clone();
    let s = |x: &str| Slot::S(x.to_string());

    let rules = if seventh {
        if land {
            if n == 0 || n > 2 {
                s("L")
            } else {
                Slot::S(format!("{}L", c(0)))
            }
        } else if n == 1 {
            Slot::S(c(0))
        } else if n >= 2 {
            s("M")
        } else if artifact {
            s("A")
        } else {
            s("C")
        }
    } else if land {
        if n == 0 {
            s("L")
        } else if n > 2 {
            s("ML")
        } else {
            Slot::S(format!("{}L", c(0)))
        }
    } else if n > 2 {
        if etched && artifact {
            s("A")
        } else {
            s("M")
        }
    } else if n != 0 {
        Slot::S(c(0))
    } else if borderless && !artifact {
        s("C")
    } else {
        s("A")
    };

    let mut rules_right = Slot::Undef;
    if n == 2 {
        if land {
            rules_right = Slot::S(format!("{}L", c(1)));
        } else if !seventh {
            rules_right = Slot::S(c(1));
        }
    }
    let mut pinline = rules.clone();
    let mut pinline_right = rules_right.clone();
    if seventh && land && n >= 2 {
        pinline = s("L");
        pinline_right = Slot::Null;
    }

    let type_title = if n >= 2 {
        if hybrid || land {
            if n >= 3 {
                s("M")
            } else {
                s("L")
            }
        } else {
            s("M")
        }
    } else if land {
        if n == 0 {
            s("L")
        } else if etched {
            if n == 1 {
                Slot::S(c(0))
            } else {
                s("L")
            }
        } else {
            Slot::S(format!("{}L", c(0)))
        }
    } else if n == 1 {
        Slot::S(c(0))
    } else if borderless && !artifact {
        s("C")
    } else {
        s("A")
    };

    let pt = if power {
        if vehicle {
            s("V")
        } else if type_title == s("L") {
            s("C")
        } else {
            type_title.clone()
        }
    } else {
        Slot::Undef
    };

    let frame = if seventh {
        if land {
            s("L")
        } else {
            pinline.clone()
        }
    } else if land {
        if etched {
            if n > 2 {
                s("M")
            } else if n > 0 {
                Slot::S(c(0))
            } else {
                s("L")
            }
        } else {
            s("L")
        }
    } else if vehicle {
        s("V")
    } else if artifact {
        s("A")
    } else if n > 2 {
        s("M")
    } else if n == 2 {
        if hybrid || etched {
            Slot::S(c(0))
        } else {
            s("M")
        }
    } else if n == 1 {
        Slot::S(c(0))
    } else {
        s("L")
    };

    let frame_right = if !(vehicle || artifact) && n == 2 && (hybrid || etched) { Slot::S(c(1)) } else { Slot::Undef };
    FrameProps { pinline, pinline_right, rules, rules_right, type_title, pt, frame, frame_right }
}

const WUBRG: [char; 5] = ['W', 'U', 'B', 'R', 'G'];

fn color_letters(text: &str) -> Vec<String> {
    text.to_uppercase().chars().filter(|c| WUBRG.contains(c)).map(String::from).collect()
}

fn unique(list: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for x in list {
        if !out.contains(&x) {
            out.push(x);
        }
    }
    out
}

// ------------------------------------------------------------------------------------ the builder

/// Inputs of [`build_auto_frame`].
#[derive(Debug, Clone)]
pub struct BuildInput {
    /// Frame colours as given (not upper-cased: the Vault and Japan styles use them as given).
    pub colors: Vec<String>,
    pub mana_cost: String,
    pub type_line: String,
    /// True when the card has a power/toughness box (any truthy value).
    pub power: bool,
    pub mana_cost2: String,
    /// "Use Nyx frame for all Enchantments" (default true).
    pub always_nyx: bool,
}

impl Default for BuildInput {
    fn default() -> Self {
        BuildInput { colors: vec![], mana_cost: String::new(), type_line: String::new(), power: false, mana_cost2: String::new(), always_nyx: true }
    }
}

fn opt_text(v: Option<&Value>) -> String {
    js::str_or(v, "")
}

impl BuildInput {
    /// From the JS option object `{ colors, manaCost, typeLine, power | pt | toughness, manaCost2, alwaysNyx }`.
    pub fn from_value(o: &Value) -> BuildInput {
        let colors = match o.get("colors") {
            Some(Value::Array(a)) => a.iter().map(|c| js::to_string(Some(c))).collect(),
            _ => vec![],
        };
        let pick = |k: &str| match o.get(k) {
            None | Some(Value::Null) => None,
            v => v,
        };
        let power = pick("power").or_else(|| pick("pt")).or_else(|| pick("toughness"));
        BuildInput {
            colors,
            mana_cost: opt_text(o.get("manaCost")),
            type_line: opt_text(o.get("typeLine")),
            power: js::truthy(power),
            mana_cost2: opt_text(o.get("manaCost2")),
            always_nyx: o.get("alwaysNyx") != Some(&Value::Bool(false)),
        }
    }
}

/// The frame layers (top first) auto-frame builds for a card with the given style.
pub fn build_auto_frame(style: &str, o: &BuildInput) -> Vec<Value> {
    let Some(s) = style_by_id(style) else { return vec![] };
    let colors = &o.colors;
    let id = s.id;
    let variant = match id {
        "Borderless" | "BorderlessUB" => Some("Borderless"),
        "Etched" => Some("Etched"),
        "Seventh" => Some("Seventh"),
        _ => None,
    };
    let mut p = frame_properties(colors, &o.mana_cost, &o.type_line, o.power, variant);
    if id == "Vault" && colors.len() == 2 {
        p.frame = Slot::S(colors[0].clone());
        p.frame_right = Slot::S(colors[1].clone());
        p.rules = Slot::S(colors[0].clone());
        p.rules_right = Slot::S(colors[1].clone());
    }
    if id == "JapanShowcase" && colors.len() == 2 {
        p.pt = Slot::S(colors[1].clone());
    }

    let ty = o.type_line.to_lowercase();
    let nyx = ty.contains("enchantment creature") || ty.contains("enchantment artifact") || (o.always_nyx && ty.contains("enchantment"));
    // "false" stands for JS `false` (the UB look without Nyx).
    let look: &str = if id == "UB" || id == "UBNew" {
        if nyx {
            "Nyx"
        } else {
            "false"
        }
    } else if id == "8th" {
        if nyx {
            "Nyx"
        } else {
            "regular"
        }
    } else if !["Seventh", "8th", "Borderless", "BorderlessUB"].contains(&id) {
        if ty.contains("snow") {
            "snow"
        } else if nyx {
            "Nyx"
        } else {
            "regular"
        }
    } else {
        "regular"
    };
    let extra = s.extra.unwrap_or(false);
    let st = s.fixed_style.unwrap_or(look);
    let make = |letter: &str, part: Part, half: bool| family_layer(s.family, letter, part, half, st, extra);

    let mut out: Vec<Option<Value>> = Vec::new();
    if s.crown && ty.contains("legendary") {
        if look == "Nyx" {
            if p.pinline_right.truthy() {
                out.push(make(p.pinline_right.str(), Some("Inner Crown"), true));
            }
            out.push(make(p.pinline.str(), Some("Inner Crown"), false));
        }
        if p.pinline_right.truthy() {
            out.push(make(p.pinline_right.str(), Some("Crown"), true));
        }
        out.push(make(p.pinline.str(), Some("Crown"), false));
        if ["Borderless", "BorderlessUB", "M15BoxTopper", "M15ExtendedArtShort"].contains(&id) {
            out.push(Some(json!({ "name": "Legend Crown Outline", "src": "/img/frames/m15/crowns/m15CrownFloatingOutline.png", "masks": [], "bounds": { "x": 0.028, "y": 0.0172, "width": 0.944, "height": 0.1062 } })));
        }
        if id != "Vault" {
            let mut cover = make(p.pinline.str(), Some("Crown Border Cover"), false);
            if id == "Borderless" || id == "BorderlessUB" {
                if let Some(Value::Object(m)) = cover.as_mut() {
                    m.insert("erase".into(), Value::Bool(true));
                }
            }
            out.push(cover);
        }
    }
    if s.stamp {
        if id == "M15EighthUB" {
            let land = ty.contains("land");
            let multi = p.pinline_right.truthy();
            if land || multi {
                let strip_l = |x: &str| x.chars().filter(|c| *c != 'L' && *c != 'l').collect::<String>();
                if multi {
                    out.push(make(&strip_l(p.pinline_right.str()), Some("Stamp Pinline"), true));
                }
                out.push(make(&strip_l(p.pinline.str()), Some("Stamp Pinline"), false));
                let letter = if land { "l".to_string() } else { format!("{}{}", p.pinline.str(), p.pinline_right.str()) };
                out.push(make(&letter, Some("Stamp"), false));
            } else {
                out.push(make(p.pinline.str(), Some("Stamp"), false));
            }
        } else {
            if id == "Vault" {
                out.push(make("plain", Some("Plain Stamp"), false));
            }
            if p.pinline_right.truthy() {
                out.push(make(p.pinline_right.str(), Some("Stamp"), true));
            }
            out.push(make(p.pinline.str(), Some("Stamp"), false));
        }
    }
    if s.pt && p.pt.truthy() {
        out.push(make(p.pt.str(), Some("PT"), false));
    }
    if p.pinline_right.truthy() {
        out.push(make(p.pinline_right.str(), Some("Pinline"), true));
    }
    out.push(make(p.pinline.str(), Some("Pinline"), false));

    if id == "Seventh" {
        if p.rules_right.truthy() {
            out.push(make(p.rules_right.str(), Some("Rules"), true));
        }
        out.push(make(p.rules.str(), Some("Rules"), false));
        out.push(make(p.frame.str(), Some("Frame"), false));
        out.push(make(p.pinline.str(), Some("Textbox Pinline"), false));
        out.push(make(p.frame.str(), Some("Border"), false));
    } else {
        out.push(make(p.type_title.str(), Some("Type"), false));
        out.push(make(p.type_title.str(), Some("Title"), false));
        if id == "Adventure" {
            out.extend(adventure_layers(&o.mana_cost2, &make));
        }
        if id == "Omen" {
            out.extend(second_spell_layers(&o.mana_cost2, &make, "Omen", "Omen Type/Title", "Omen (Right Half)", None));
        }
        if id == "Prepare" {
            out.extend(second_spell_layers(&o.mana_cost2, &make, "Prepare Spell", "Prepare Spell Type/Title", "Prepare Spell (Right Half)", Some("Prepare Spell Pinline")));
        }
        if p.pinline_right.truthy() {
            out.push(make(p.rules_right.str(), Some("Rules"), true));
        }
        out.push(make(p.rules.str(), Some("Rules"), false));
        if p.frame_right.truthy() {
            out.push(make(p.frame_right.str(), Some("Frame"), true));
        }
        out.push(make(p.frame.str(), Some("Frame"), false));
        out.push(make(p.frame.str(), Some("Border"), false));
    }
    // A part the family has no mask for builds nothing.
    out.into_iter().flatten().collect()
}

type Make<'a> = dyn Fn(&str, Part, bool) -> Option<Value> + 'a;

fn adventure_layers(mana2: &str, make: &Make) -> Vec<Option<Value>> {
    let mut colors: Vec<String> = vec![];
    if !mana2.is_empty() {
        let letters = color_letters(mana2);
        if mana2.contains('/') {
            colors = if letters.len() > 2 {
                vec!["M".into()]
            } else if letters.len() == 1 {
                vec![letters[0].clone()]
            } else {
                vec!["L".into()]
            };
        } else {
            let u = unique(letters);
            colors = if u.len() > 2 { vec!["M".into()] } else { u };
        }
    }
    match colors.len() {
        0 => vec![],
        1 => vec![make(&colors[0], Some("Rules (Left)"), false)],
        _ => vec![make(&colors[1], Some("Rules (Left, Multicolor)"), false), make(&colors[0], Some("Rules (Left)"), false)],
    }
}

fn second_spell_layers(mana2: &str, make: &Make, part: &str, type_title: &str, right: &str, pinline: Option<&str>) -> Vec<Option<Value>> {
    let hybrid = !mana2.is_empty() && mana2.contains('/');
    let mut colors = if mana2.is_empty() { vec![] } else { unique(color_letters(mana2)) };
    if colors.is_empty() {
        colors = vec!["A".into()];
    }
    let mut out = vec![];
    if colors.len() == 1 {
        out.push(make(&colors[0], Some(part), false));
        if hybrid {
            out.push(make("L", Some(type_title), false));
        }
    } else {
        out.push(make(if hybrid && colors.len() == 2 { "L" } else { "M" }, Some(type_title), false));
        out.push(make(&colors[1], Some(right), false));
        out.push(make(&colors[0], Some(part), false));
    }
    if let Some(pl) = pinline {
        out.push(make(&colors[0], Some(pl), false));
    }
    out
}

// ------------------------------------------------------------------------------------ reading a card

fn text_of<'a>(card: &'a Value, key: &str) -> Option<&'a Value> {
    card.get("text").and_then(|t| t.get(key)).and_then(|b| b.get("text"))
}

/// The box text only when it is a string, else "".
fn text_str(card: &Value, key: &str) -> String {
    match text_of(card, key) {
        Some(Value::String(s)) => s.clone(),
        _ => String::new(),
    }
}

/// Frame colours of a card from its text: the mana cost's colours, or for lands the mana they
/// produce ("Add {G}", basic land types, fetch lands, "any color").
pub fn detect_colors(card: &Value) -> Vec<String> {
    let ty = text_str(card, "type");
    if !ty.to_lowercase().contains("land") {
        return unique(color_letters(&text_str(card, "mana")));
    }
    let mut rules = text_str(card, "rules");
    let cut = rules.find("{flavor}").or_else(|| rules.find("{oldflavor}"));
    if let Some(c) = cut {
        rules.truncate(c);
    }
    let mut colors: Vec<String> = vec![];
    for line in rules.split('\n') {
        // (JS finds " add" in the lower-cased line and slices the original line at that UTF-16
        // position; the same is done here.)
        let lower = line.to_lowercase();
        let (at, len) = match line.find("Add") {
            Some(a) => (js::utf16_len(&line[..a]), 3),
            None => match lower.find(" add") {
                Some(a) => (js::utf16_len(&lower[..a]), 4),
                None => continue,
            },
        };
        let after = js::slice_utf16_from(line, at + len).to_lowercase();
        for c in WUBRG {
            if after.contains(&format!("{{{}}}", c.to_ascii_lowercase())) {
                colors.push(c.to_string());
            }
        }
    }
    let low_rules = rules.to_lowercase();
    let low_type = ty.to_lowercase();
    for (c, basic) in [("W", "plains"), ("U", "island"), ("B", "swamp"), ("R", "mountain"), ("G", "forest")] {
        if !colors.iter().any(|x| x == c) && (low_rules.contains(basic) || low_type.contains(basic)) {
            colors.push(c.into());
        }
    }
    if low_rules.contains("search") && colors.is_empty() {
        let to_hand = rules.contains("into your hand");
        let tapped = rules.contains("tapped") && !low_rules.contains("enters the battlefield tapped") && !low_rules.contains("untap");
        colors = if to_hand || tapped { vec![] } else { WUBRG.iter().map(|c| c.to_string()).collect() };
    }
    if colors.is_empty() && ["any color", "any one color", "choose a color", "any combination of colors"].iter().any(|s| rules.contains(s)) {
        colors = WUBRG.iter().map(|c| c.to_string()).collect();
    }
    colors
}

/// What auto-frame reads from a card: `{ colors, manaCost, typeLine, power, manaCost2 }`.
pub fn auto_frame_inputs(card: &Value) -> Value {
    let t = |k: &str| match text_of(card, k) {
        v if js::truthy(v) => v.unwrap().clone(),
        _ => Value::from(""),
    };
    json!({ "colors": detect_colors(card), "manaCost": t("mana"), "typeLine": t("type"), "power": t("pt"), "manaCost2": t("mana2") })
}

/// Layers Spellforge keeps through an auto-frame rebuild (colour pips, transform icons, holo stamps).
pub fn is_hand_layer(layer: &Value) -> bool {
    if !js::truthy(Some(layer)) {
        return false;
    }
    let field = |k: &str| match layer.get(k) {
        v if js::truthy(v) => js::to_string(v),
        _ => String::new(),
    };
    let src = field("src");
    let name = field("name");
    if src.contains("/ciPips/") || src.contains("/transform/icons/") || src.contains("/stamp/") {
        return true;
    }
    has_word(&name, "Pip") || name.contains("Pip Base") || name.contains("Holo Stamp") || name.contains("Transform Icon")
}

/// `\bword\b` with JavaScript's ASCII word characters.
fn has_word(s: &str, word: &str) -> bool {
    let is_w = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
    let mut from = 0;
    while let Some(i) = s[from..].find(word) {
        let at = from + i;
        let before = s[..at].chars().next_back();
        let after = s[at + word.len()..].chars().next();
        if !is_w(before) && !is_w(after) {
            return true;
        }
        from = at + word.len();
    }
    false
}

/// Options of [`auto_frame_card`].
#[derive(Debug, Clone, Copy)]
pub struct AutoFrameOptions {
    pub always_nyx: bool,
    /// Spellforge's own rules: keep pips, transform icons and holo stamps; no change when the
    /// rebuild gives the same layers (default true).
    pub spellforge: bool,
}

impl Default for AutoFrameOptions {
    fn default() -> Self {
        AutoFrameOptions { always_nyx: true, spellforge: true }
    }
}

/// Rebuilds a card's frame layers. Returns None when nothing changes (style off or unknown, or
/// the same layers), else the new card. The input is not changed.
pub fn auto_frame_card(card: &Value, style: Option<&str>, o: AutoFrameOptions) -> Option<Value> {
    let style_id = match style {
        Some(s) => s.to_string(),
        None => match card.get("sfAutoFrame") {
            None => "undefined".into(),
            v => js::to_string(v),
        },
    };
    let s = style_by_id(&style_id)?;
    if !js::truthy(Some(card)) {
        return None;
    }
    let inputs = auto_frame_inputs(card);
    let mut bi = BuildInput::from_value(&inputs);
    bi.always_nyx = o.always_nyx;
    let built = build_auto_frame(s.id, &bi);
    let frames: &[Value] = card.get("frames").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
    let preserved: Vec<usize> = (0..frames.len()).filter(|&i| kept_by_style(s.id, &frames[i])).collect();
    let hand: Vec<usize> = if o.spellforge { (0..frames.len()).filter(|&i| is_hand_layer(&frames[i]) && !preserved.contains(&i)).collect() } else { vec![] };
    let pt_box = card.get("text").and_then(|t| t.get("pt"));
    let vehicle_text = js::truthy(card.get("text"))
        && js::truthy(pt_box)
        && js::str_or(inputs.get("typeLine"), "").contains("Vehicle")
        && !js::to_string(pt_box.and_then(|b| b.get("text"))).contains("fff");
    let mut next: Vec<Value> = hand.iter().chain(preserved.iter()).map(|&i| frames[i].clone()).collect();
    next.extend(built);
    let next_v = Value::Array(next);
    if o.spellforge && !vehicle_text && js::same_json(&next_v, &Value::Array(frames.to_vec()), Some("image")) {
        return None;
    }
    let mut out = card.clone();
    let m = out.as_object_mut()?;
    m.insert("frames".into(), next_v);
    if vehicle_text {
        if let Some(Value::Object(pt)) = m.get_mut("text").and_then(|t| t.get_mut("pt")) {
            let cur = js::to_string(pt.get("text"));
            pt.insert("text".into(), Value::String(format!("{{fontcolor#fff}}{cur}")));
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bi(colors: &[&str], mana: &str, ty: &str, power: &str) -> BuildInput {
        BuildInput { colors: colors.iter().map(|s| s.to_string()).collect(), mana_cost: mana.into(), type_line: ty.into(), power: !power.is_empty(), ..Default::default() }
    }

    #[test]
    fn styles_and_configs() {
        let all = auto_frame_styles();
        assert_eq!(all.as_array().unwrap().len(), 21);
        assert_eq!(frame_style_config("false"), Value::Null);
        assert_eq!(frame_style_config("BorderlessUB")["pack"], json!("Borderless"));
        assert_eq!(frame_style_config("FullArtNew")["group"], json!("Accurate"));
    }

    #[test]
    fn colour_rules() {
        let p = frame_properties(&["U".into(), "W".into()], "{W}{U}", "Creature", true, None);
        assert_eq!(
            p.to_value(),
            json!({"pinline":"W","pinlineRight":"U","rules":"W","rulesRight":"U","typeTitle":"M","pt":"M","frame":"M"})
        );
        let h = frame_properties(&["W".into(), "U".into()], "{W/U}", "Creature", true, None);
        assert_eq!((h.type_title.str(), h.pt.str(), h.frame.str(), h.frame_right.str()), ("L", "C", "W", "U"));
        assert_eq!(frame_properties(&[], "{3}", "Artifact — Vehicle", true, None).pt.str(), "V");
        assert_eq!(frame_properties(&["G".into()], "", "Land", false, None).pinline.str(), "GL");
        assert_eq!(frame_properties(&[], "", "Creature — Eldrazi", false, Some("Borderless")).type_title.str(), "C");
        let sev = frame_properties(&["W".into(), "U".into()], "", "Land", false, Some("Seventh"));
        assert_eq!(sev.to_value()["pinlineRight"], Value::Null);
    }

    #[test]
    fn builds_regular_legend() {
        let layers = build_auto_frame("M15Regular-1", &bi(&["R"], "{R}", "Legendary Creature — Goblin", "1/1"));
        let names: Vec<&str> = layers.iter().map(|l| l["name"].as_str().unwrap()).collect();
        assert_eq!(names, vec!["Red Legend Crown", "Legend Crown Border Cover", "Red Power/Toughness", "Red Frame", "Red Frame", "Red Frame", "Red Frame", "Red Frame", "Red Frame"]);
        assert_eq!(layers[0]["src"], json!("/img/frames/m15/crowns/m15CrownR.png"));
        assert_eq!(serde_json::to_string(&layers[0]["bounds"]).unwrap(), r#"{"height":0.1667,"width":0.9454,"x":0.0274,"y":0.0191}"#);
        assert_eq!(layers[3]["masks"][0]["src"], json!("/img/frames/m15/regular/m15MaskPinline.png"));
        assert_eq!(layers[3]["src"], json!("/img/frames/m15/regular/m15FrameR.png"));
    }

    #[test]
    fn quirks_kept() {
        let layers = build_auto_frame("M15EighthUB", &bi(&["W", "U"], "{W}{U}", "Creature", ""));
        assert!(layers.iter().any(|l| l["name"] == json!("undefined Holo Stamp")));
        let nyx = build_auto_frame("M15Regular-1", &bi(&["G"], "{G}", "Enchantment", ""));
        assert!(nyx.iter().any(|l| l["src"].as_str().unwrap().contains("Nyx")));
        let mut no = bi(&["G"], "{G}", "Enchantment", "");
        no.always_nyx = false;
        assert!(!build_auto_frame("M15Regular-1", &no).iter().any(|l| l["src"].as_str().unwrap().contains("Nyx")));
        assert!(build_auto_frame("nope", &no).is_empty());
    }

    #[test]
    fn land_colours() {
        let land = |rules: &str, ty: &str| json!({"text": {"type": {"text": ty}, "rules": {"text": rules}, "mana": {"text": ""}}});
        assert_eq!(detect_colors(&land("{T}: Add {U} or {B}.", "Land")), vec!["U", "B"]);
        assert_eq!(detect_colors(&land("", "Basic Land — Forest")), vec!["G"]);
        assert_eq!(detect_colors(&land("{T}, Pay 1 life, Sacrifice this land: Search your library for a basic land card, put it onto the battlefield, then shuffle.", "Land")).len(), 5);
        assert_eq!(detect_colors(&land("{T}: Add one mana of any color.", "Land")).len(), 5);
        assert!(detect_colors(&land("{T}: Add {C}.{flavor}Forest memories", "Land")).is_empty());
        assert_eq!(detect_colors(&json!({"text": {"type": {"text": "Creature"}, "mana": {"text": "{2}{G}{W}{W}"}}})), vec!["G", "W"]);
        assert_eq!(detect_colors(&land("{T}: Add {G}.\n{T}: Add {G}.", "Land")), vec!["G", "G"]);
    }

    #[test]
    fn auto_frame_card_keeps_layers() {
        let card = json!({
            "text": {"mana": {"text": "{3}"}, "type": {"text": "Artifact — Vehicle"}, "pt": {"text": "3/3"}, "rules": {"text": ""}},
            "frames": [
                {"name": "Pip", "src": "/img/frames/m15/ciPips/r.png", "masks": []},
                {"name": "Frame Extension", "src": "/img/x.png", "masks": []},
                {"name": "Old", "src": "/img/old.png", "masks": []}
            ]
        });
        let out = auto_frame_card(&card, Some("M15Regular-1"), AutoFrameOptions::default()).unwrap();
        let names: Vec<&str> = out["frames"].as_array().unwrap().iter().map(|f| f["name"].as_str().unwrap()).collect();
        assert_eq!(&names[..2], &["Pip", "Frame Extension"]);
        assert!(!names.contains(&"Old"));
        assert_eq!(out["text"]["pt"]["text"], json!("{fontcolor#fff}3/3"));
        assert!(auto_frame_card(&out, Some("M15Regular-1"), AutoFrameOptions::default()).is_none());
        assert!(auto_frame_card(&card, Some("false"), AutoFrameOptions::default()).is_none());
        assert!(has_word("Red Pip", "Pip") && !has_word("Pipe", "Pip"));
    }
}
