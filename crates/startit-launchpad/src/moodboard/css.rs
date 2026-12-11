//! Deterministic design-token extraction from real CSS text. No model is involved here.
use regex::Regex;
use serde::{Deserialize, Serialize};
use startit_core::{Error, Result};
use std::collections::HashMap;
use std::sync::OnceLock;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Counted {
    pub value: String,
    pub count: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Prop {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Roles {
    pub background: Option<String>,
    pub text: Option<String>,
    pub accent: Option<String>,
    /// Always says these are heuristic guesses.
    pub note: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Tokens {
    pub colors: Vec<Counted>,
    pub roles: Roles,
    pub custom_properties: Vec<Prop>,
    pub fonts: Vec<Counted>,
    pub google_fonts: Vec<String>,
    pub font_sizes: Vec<Counted>,
    pub spacing: Vec<Counted>,
    pub radii: Vec<Counted>,
    pub shadows: Vec<Counted>,
}

const ROLE_NOTE: &str =
    "Roles are a heuristic guess from how often and how bright each color is, not read from the sites' design intent.";

fn re(cell: &'static OnceLock<Regex>, pattern: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pattern).expect("valid regex"))
}

// ---------- colors ----------

fn to_hex(r: f64, g: f64, b: f64, alpha: Option<f64>) -> Option<String> {
    let byte = |v: f64| v.round().clamp(0.0, 255.0) as u8;
    let (r, g, b) = (byte(r), byte(g), byte(b));
    match alpha {
        Some(a) if a <= 0.0 => None, // fully transparent: not a color anyone sees
        Some(a) if a < 0.995 => Some(format!("#{r:02x}{g:02x}{b:02x}{:02x}", byte(a * 255.0))),
        _ => Some(format!("#{r:02x}{g:02x}{b:02x}")),
    }
}

/// `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa` to lowercase `#rrggbb` / `#rrggbbaa` (opaque alpha dropped).
pub fn normalize_hex(h: &str) -> Option<String> {
    let digits = h.strip_prefix('#')?;
    if !digits.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let d = digits.to_ascii_lowercase();
    let full: String = match d.len() {
        3 | 4 => d.chars().flat_map(|c| [c, c]).collect(),
        6 | 8 => d,
        _ => return None,
    };
    if full.len() == 8 {
        match &full[6..] {
            "ff" => return Some(format!("#{}", &full[..6])),
            "00" => return None,
            _ => {}
        }
    }
    Some(format!("#{full}"))
}

fn parts(args: &str) -> Vec<String> {
    args.replace([',', '/'], " ").split_whitespace().map(str::to_string).collect()
}

fn number(token: &str, percent_scale: f64) -> Option<f64> {
    match token.strip_suffix('%') {
        Some(p) => p.parse::<f64>().ok().map(|v| v * percent_scale),
        None => token.parse::<f64>().ok(),
    }
}

fn alpha_of(tokens: &[String]) -> Option<Option<f64>> {
    match tokens.get(3) {
        None => Some(None),
        Some(t) => number(t, 0.01).map(|a| Some(a.clamp(0.0, 1.0))),
    }
}

fn parse_rgb(args: &str) -> Option<String> {
    let t = parts(args);
    if t.len() < 3 || t.len() > 4 {
        return None;
    }
    let c = |i: usize| number(&t[i], 2.55);
    to_hex(c(0)?, c(1)?, c(2)?, alpha_of(&t)?)
}

fn parse_hsl(args: &str) -> Option<String> {
    let t = parts(args);
    if t.len() < 3 || t.len() > 4 {
        return None;
    }
    let hue = t[0].trim_end_matches("deg").parse::<f64>().ok()?.rem_euclid(360.0);
    let s = t[1].strip_suffix('%')?.parse::<f64>().ok()?.clamp(0.0, 100.0) / 100.0;
    let l = t[2].strip_suffix('%')?.parse::<f64>().ok()?.clamp(0.0, 100.0) / 100.0;
    let c = (1.0 - (2.0 * l - 1.0).abs()) * s;
    let x = c * (1.0 - ((hue / 60.0) % 2.0 - 1.0).abs());
    let m = l - c / 2.0;
    let (r, g, b) = match (hue / 60.0) as u32 {
        0 => (c, x, 0.0),
        1 => (x, c, 0.0),
        2 => (0.0, c, x),
        3 => (0.0, x, c),
        4 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    to_hex((r + m) * 255.0, (g + m) * 255.0, (b + m) * 255.0, alpha_of(&t)?)
}

/// Every color written in a CSS value, normalized to hex (one entry per occurrence).
pub fn colors_in(value: &str) -> Vec<String> {
    static HEX: OnceLock<Regex> = OnceLock::new();
    static FUNC: OnceLock<Regex> = OnceLock::new();
    let mut found: Vec<(usize, String)> = Vec::new();
    for m in re(&HEX, r"#[0-9a-fA-F]{3,8}\b").find_iter(value) {
        if let Some(h) = normalize_hex(m.as_str()) {
            found.push((m.start(), h));
        }
    }
    for cap in re(&FUNC, r"(?i)\b(rgba?|hsla?)\(([^()]*)\)").captures_iter(value) {
        let args = &cap[2];
        let parsed = if cap[1].to_ascii_lowercase().starts_with("rgb") { parse_rgb(args) } else { parse_hsl(args) };
        if let Some(h) = parsed {
            found.push((cap.get(0).map_or(0, |m| m.start()), h));
        }
    }
    found.sort_by_key(|(at, _)| *at);
    found.into_iter().map(|(_, h)| h).collect()
}

pub fn is_color(s: &str) -> bool {
    normalize_hex(s).as_deref() == Some(&s.to_ascii_lowercase())
}

fn rgb_bytes(hex: &str) -> Option<(u8, u8, u8)> {
    if hex.len() != 7 {
        return None;
    }
    let p = |i: usize| u8::from_str_radix(&hex[i..i + 2], 16).ok();
    Some((p(1)?, p(3)?, p(5)?))
}

pub fn luminance(hex: &str) -> Option<f64> {
    let (r, g, b) = rgb_bytes(hex)?;
    let lin = |c: u8| {
        let c = c as f64 / 255.0;
        if c <= 0.03928 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
    };
    Some(0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b))
}

pub fn contrast(a: &str, b: &str) -> Option<f64> {
    let (la, lb) = (luminance(a)?, luminance(b)?);
    let (hi, lo) = if la > lb { (la, lb) } else { (lb, la) };
    Some((hi + 0.05) / (lo + 0.05))
}

fn saturation(hex: &str) -> Option<f64> {
    let (r, g, b) = rgb_bytes(hex)?;
    let (r, g, b) = (r as f64 / 255.0, g as f64 / 255.0, b as f64 / 255.0);
    let (max, min) = (r.max(g).max(b), r.min(g).min(b));
    let l = (max + min) / 2.0;
    if (max - min).abs() < f64::EPSILON {
        return Some(0.0);
    }
    Some((max - min) / (1.0 - (2.0 * l - 1.0).abs()))
}

fn roles(colors: &[Counted]) -> Roles {
    let opaque: Vec<&Counted> = colors.iter().filter(|c| c.value.len() == 7).collect();
    let pick = |ok: &dyn Fn(&str) -> bool| opaque.iter().find(|c| ok(&c.value)).map(|c| c.value.clone());
    // The most frequent neutral extreme; on a tie the lighter one.
    let neutral: Vec<&&Counted> = opaque
        .iter()
        .filter(|c| {
            let (s, l) = (saturation(&c.value).unwrap_or(1.0), luminance(&c.value).unwrap_or(0.5));
            s < 0.25 && (l > 0.8 || l < 0.08)
        })
        .collect();
    let top = neutral.iter().map(|c| c.count).max();
    let background = neutral
        .iter()
        .filter(|c| Some(c.count) == top)
        .max_by(|a, b| {
            luminance(&a.value).partial_cmp(&luminance(&b.value)).unwrap_or(std::cmp::Ordering::Equal)
        })
        .map(|c| c.value.clone());
    let base = background.clone().unwrap_or_else(|| "#ffffff".into());
    let text = pick(&|c| saturation(c).unwrap_or(1.0) < 0.35 && contrast(c, &base).unwrap_or(0.0) >= 4.5);
    let accent = pick(&|c| {
        let l = luminance(c).unwrap_or(0.0);
        saturation(c).unwrap_or(0.0) >= 0.4 && l > 0.05 && l < 0.8 && contrast(c, &base).unwrap_or(0.0) >= 2.0
    });
    Roles { background, text, accent, note: ROLE_NOTE.into() }
}

// ---------- other value checks ----------

fn length_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    re(&R, r"^-?(\d+\.?\d*|\.\d+)(px|rem|em|%|vw|vh|vmin|vmax|ch|pt)$")
}

/// A plain CSS length such as `16px` or `1.5rem`, or `0`.
pub fn safe_length(s: &str) -> bool {
    s == "0" || length_re().is_match(s)
}

fn nonzero_length(s: &str) -> bool {
    length_re().captures(s).and_then(|c| c[1].parse::<f64>().ok()).is_some_and(|n| n != 0.0)
}

/// A font-family stack with nothing that could break out of a CSS declaration.
pub fn safe_font(s: &str) -> bool {
    !s.is_empty()
        && s.chars().count() <= 150
        && s.chars().all(|c| c.is_alphanumeric() || matches!(c, ' ' | ',' | '\'' | '"' | '-' | '_' | '.'))
}

pub fn safe_shadow(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 200
        && !s.to_ascii_lowercase().contains("url(")
        && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | ',' | '.' | '#' | '(' | ')' | '%' | '-' | '+' | '/'))
}

fn safe_custom_value(s: &str) -> bool {
    s.len() <= 200
        && !s.to_ascii_lowercase().contains("url(")
        && !s.contains("/*")
        && s.chars().all(|c| !matches!(c, ';' | '{' | '}' | '<' | '>' | '\\' | '\n' | '\r'))
}

impl Tokens {
    /// Check a token set (for example one a model edited) and return it cleaned, or say what is wrong.
    pub fn validated(mut self) -> Result<Tokens> {
        let bad = |what: &str, v: &str| Error::Model(format!("{what} \"{}\" is not valid", v.chars().take(40).collect::<String>()));
        let mut colors = Vec::new();
        for c in &self.colors {
            let v = c.value.to_ascii_lowercase();
            if !is_color(&v) {
                return Err(bad("color", &c.value));
            }
            if !colors.iter().any(|x: &Counted| x.value == v) {
                colors.push(Counted { value: v, count: c.count });
            }
        }
        self.colors = colors.into_iter().take(40).collect();
        for slot in [&mut self.roles.background, &mut self.roles.text, &mut self.roles.accent] {
            if let Some(v) = slot.as_mut().filter(|v| !v.trim().is_empty()) {
                *v = v.trim().to_ascii_lowercase();
                if !is_color(v) {
                    return Err(bad("role color", v));
                }
            } else {
                *slot = None;
            }
        }
        self.roles.note = ROLE_NOTE.into();
        for f in &self.fonts {
            if !safe_font(&f.value) {
                return Err(bad("font", &f.value));
            }
        }
        for (what, list) in [("font size", &self.font_sizes), ("spacing value", &self.spacing), ("radius", &self.radii)] {
            for c in list {
                if !safe_length(&c.value) {
                    return Err(bad(what, &c.value));
                }
            }
        }
        for s in &self.shadows {
            if !safe_shadow(&s.value) {
                return Err(bad("shadow", &s.value));
            }
        }
        for p in &self.custom_properties {
            if !p.name.starts_with("--")
                || p.name.len() > 80
                || !p.name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
                || !safe_custom_value(&p.value)
            {
                return Err(bad("custom property", &p.name));
            }
        }
        self.google_fonts.retain(|g| g.chars().all(|c| c.is_ascii_alphanumeric() || c == ' '));
        self.fonts.truncate(10);
        self.font_sizes.truncate(16);
        self.spacing.truncate(16);
        self.radii.truncate(10);
        self.shadows.truncate(8);
        self.custom_properties.truncate(60);
        self.google_fonts.truncate(8);
        Ok(self)
    }
}

// ---------- extraction ----------

#[derive(Default)]
pub struct Raw {
    colors: HashMap<String, u32>,
    fonts: HashMap<String, u32>,
    sizes: HashMap<String, u32>,
    spacing: HashMap<String, u32>,
    radii: HashMap<String, u32>,
    shadows: HashMap<String, u32>,
    custom: Vec<Prop>,
}

fn bump(map: &mut HashMap<String, u32>, key: String) {
    *map.entry(key).or_insert(0) += 1;
}

fn collapse(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn ranked(map: HashMap<String, u32>, limit: usize) -> Vec<Counted> {
    let mut v: Vec<Counted> = map.into_iter().map(|(value, count)| Counted { value, count }).collect();
    v.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.value.cmp(&b.value)));
    v.truncate(limit);
    v
}

impl Raw {
    /// Add the declarations found in a stylesheet.
    pub fn add_css(&mut self, css: &str) {
        static COMMENT: OnceLock<Regex> = OnceLock::new();
        static URL: OnceLock<Regex> = OnceLock::new();
        let css = re(&COMMENT, r"(?s)/\*.*?\*/").replace_all(css, " ");
        // Data URIs and font sources carry no design tokens and contain stray `;` and `#`.
        let css = re(&URL, r#"(?is)url\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\)"#).replace_all(&css, "url()");
        self.add_declarations(&css);
    }

    /// Add the declarations of one `style="..."` attribute.
    pub fn add_inline_style(&mut self, style: &str) {
        self.add_css(style);
    }

    fn add_declarations(&mut self, css: &str) {
        static DECL: OnceLock<Regex> = OnceLock::new();
        for cap in re(&DECL, r"(--[\w-]+|[a-zA-Z-]+)\s*:\s*([^;{}]+)").captures_iter(css) {
            let prop = cap[1].to_ascii_lowercase();
            let value = collapse(&cap[2].replace("!important", ""));
            if value.is_empty() {
                continue;
            }
            for c in colors_in(&value) {
                bump(&mut self.colors, c);
            }
            let has_var = value.contains("var(");
            let words = || value.split(|c: char| c.is_whitespace() || c == '/').filter(|w| !w.is_empty());
            if prop.starts_with("--") {
                if self.custom.len() < 200 && !self.custom.iter().any(|p| p.name == cap[1]) {
                    self.custom.push(Prop { name: cap[1].to_string(), value: value.chars().take(200).collect() });
                }
            } else if prop == "font-family" {
                if !has_var && !value.contains("inherit") && safe_font(&value) {
                    bump(&mut self.fonts, value.clone());
                }
            } else if prop == "font-size" {
                for w in words().filter(|w| nonzero_length(w)) {
                    bump(&mut self.sizes, w.to_string());
                }
            } else if prop.starts_with("margin") || prop.starts_with("padding") || prop.ends_with("gap") {
                for w in words().filter(|w| nonzero_length(w) && !w.ends_with('%')) {
                    bump(&mut self.spacing, w.to_string());
                }
            } else if prop.starts_with("border") && prop.ends_with("radius") {
                for w in words().filter(|w| nonzero_length(w)) {
                    bump(&mut self.radii, w.to_string());
                }
            } else if prop == "box-shadow" && !has_var && value != "none" && safe_shadow(&value) {
                bump(&mut self.shadows, value.clone());
            }
        }
    }

    /// Rank everything by how often it appears and assign heuristic roles.
    pub fn finish(self, google_fonts: Vec<String>) -> Tokens {
        let colors = ranked(self.colors, 24);
        let roles = roles(&colors);
        Tokens {
            colors,
            roles,
            custom_properties: self.custom.into_iter().take(60).collect(),
            fonts: ranked(self.fonts, 8),
            google_fonts,
            font_sizes: ranked(self.sizes, 12),
            spacing: ranked(self.spacing, 12),
            radii: ranked(self.radii, 8),
            shadows: ranked(self.shadows, 6),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colors_normalize_to_hex() {
        assert_eq!(normalize_hex("#FFF").unwrap(), "#ffffff");
        assert_eq!(normalize_hex("#0a0B").unwrap(), "#00aa00bb");
        assert_eq!(normalize_hex("#112233ff").unwrap(), "#112233");
        assert!(normalize_hex("#12345").is_none());
        assert_eq!(colors_in("rgb(255, 0, 0)"), vec!["#ff0000"]);
        assert_eq!(colors_in("rgba(0 128 255 / 50%)"), vec!["#0080ff80"]);
        assert_eq!(colors_in("hsl(120, 100%, 25%)"), vec!["#008000"]);
        assert_eq!(colors_in("hsla(0, 0%, 100%, 0)"), Vec::<String>::new());
        assert_eq!(colors_in("1px solid #ABC, 0 0 4px rgb(0,0,0)"), vec!["#aabbcc", "#000000"]);
        assert!(colors_in("var(--x)").is_empty());
        assert!(is_color("#a1b2c3") && !is_color("red") && !is_color("#ggg"));
    }

    const CSS: &str = r#"
        /* #123456 in a comment is ignored */
        :root { --brand: #0b7285; --radius: 8px; --font-ui: "Inter", sans-serif; }
        body { background: #ffffff; color: #111; font-family: Inter, system-ui, sans-serif; font-size: 16px; margin: 0 auto; padding: 8px 16px; }
        h1 { font-size: 2.5rem; color: #0B7285; font-family: Inter, system-ui, sans-serif; margin-bottom: 24px; }
        .card { border-radius: 8px; box-shadow: 0 1px 2px rgba(0,0,0,.2); background: hsl(200 80% 40%); padding: 16px; gap: 8px; }
        .pill { border-radius: 9999px; border-top-left-radius: 4px; background: url("data:image/svg+xml;utf8,<svg fill='%23fff'>;</svg>"); }
        .btn { background: #0b7285 !important; color: white; font-size: 16px }
    "#;

    #[test]
    fn extracts_and_ranks_tokens() {
        let mut raw = Raw::default();
        raw.add_css(CSS);
        raw.add_inline_style("color: rgb(17,17,17); margin: 24px");
        let t = raw.finish(vec![]);
        assert_eq!(t.colors[0], Counted { value: "#0b7285".into(), count: 3 });
        assert!(t.colors.iter().any(|c| c.value == "#111111" && c.count == 2));
        assert!(!t.colors.iter().any(|c| c.value == "#123456"));
        assert_eq!(t.fonts[0], Counted { value: "Inter, system-ui, sans-serif".into(), count: 2 });
        assert_eq!(t.font_sizes[0], Counted { value: "16px".into(), count: 2 });
        assert!(t.font_sizes.iter().any(|c| c.value == "2.5rem"));
        assert_eq!(t.radii.iter().map(|c| c.value.as_str()).collect::<Vec<_>>(), vec!["4px", "8px", "9999px"]);
        assert!(t.spacing.iter().any(|c| c.value == "16px" && c.count == 2));
        assert!(!t.spacing.iter().any(|c| c.value == "0"));
        assert_eq!(t.shadows.len(), 1);
        assert!(t.custom_properties.iter().any(|p| p.name == "--brand" && p.value == "#0b7285"));
    }

    #[test]
    fn roles_are_heuristic_and_labelled() {
        let mut raw = Raw::default();
        raw.add_css(CSS);
        let t = raw.finish(vec![]);
        assert_eq!(t.roles.background.as_deref(), Some("#ffffff"));
        assert_eq!(t.roles.text.as_deref(), Some("#111111"));
        assert_eq!(t.roles.accent.as_deref(), Some("#0b7285"));
        assert!(t.roles.note.contains("heuristic"));
    }

    #[test]
    fn validation_rejects_unsafe_values() {
        let ok = Tokens {
            colors: vec![Counted { value: "#ABCDEF".into(), count: 1 }],
            fonts: vec![Counted { value: "Inter, sans-serif".into(), count: 1 }],
            radii: vec![Counted { value: "8px".into(), count: 1 }],
            ..Default::default()
        };
        assert_eq!(ok.clone().validated().unwrap().colors[0].value, "#abcdef");
        let mut bad = ok.clone();
        bad.fonts[0].value = "x; } body { display:none".into();
        assert!(bad.validated().is_err());
        let mut bad = ok.clone();
        bad.colors[0].value = "red".into();
        assert!(bad.validated().is_err());
        let mut bad = ok.clone();
        bad.radii[0].value = "8px; x".into();
        assert!(bad.validated().is_err());
        let mut bad = ok;
        bad.roles.accent = Some("</style>".into());
        assert!(bad.validated().is_err());
    }
}
