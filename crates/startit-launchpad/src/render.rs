//! Deterministic static-site rendering for a landing page: no model involved, every piece of
//! text is HTML-escaped, every design token is re-validated before it reaches the CSS.
use crate::landing::Content;
use crate::moodboard::css::{self, Tokens};

/// Where the page lives. `canonical` is true only when the real URL is known.
pub struct Site {
    pub name: String,
    pub base_url: String,
    pub canonical: bool,
}

pub fn esc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

/// JSON for a `<script type="application/ld+json">` block that cannot close the script early.
fn ld_json(v: &serde_json::Value) -> String {
    v.to_string().replace('<', "\\u003c").replace('>', "\\u003e").replace('&', "\\u0026")
}

// ---------- theme ----------

struct Theme {
    bg: String,
    text: String,
    muted: String,
    accent: String,
    accent_ink: String,
    on_accent: String,
    surface: String,
    line: String,
    radius: String,
    font: String,
    google: Option<String>,
}

fn rgb(hex: &str) -> (f64, f64, f64) {
    let p = |i: usize| u8::from_str_radix(&hex[i..i + 2], 16).unwrap_or(0) as f64;
    (p(1), p(3), p(5))
}

fn mix(a: &str, b: &str, t: f64) -> String {
    let ((r1, g1, b1), (r2, g2, b2)) = (rgb(a), rgb(b));
    let m = |x: f64, y: f64| (x + (y - x) * t).round().clamp(0.0, 255.0) as u8;
    format!("#{:02x}{:02x}{:02x}", m(r1, r2), m(g1, g2), m(b1, b2))
}

/// An opaque #rrggbb from a token, or the fallback.
fn opaque(candidate: Option<&String>, fallback: &str) -> String {
    match candidate {
        Some(c) if c.len() == 7 && css::is_color(c) => c.clone(),
        _ => fallback.to_string(),
    }
}

fn theme(tokens: Option<&Tokens>) -> Theme {
    let roles = tokens.map(|t| &t.roles);
    let bg = opaque(roles.and_then(|r| r.background.as_ref()), "#ffffff");
    let mut text = opaque(roles.and_then(|r| r.text.as_ref()), "#14202b");
    if css::contrast(&text, &bg).unwrap_or(0.0) < 4.5 {
        text = if css::luminance(&bg).unwrap_or(1.0) > 0.4 { "#111111".into() } else { "#f5f5f5".into() };
    }
    let accent = opaque(roles.and_then(|r| r.accent.as_ref()), "#0b7285");
    let accent_ink = if css::contrast(&accent, &bg).unwrap_or(0.0) >= 4.5 { accent.clone() } else { text.clone() };
    let on_accent = if css::contrast(&accent, "#ffffff").unwrap_or(0.0) >= css::contrast(&accent, "#111111").unwrap_or(0.0) {
        "#ffffff"
    } else {
        "#111111"
    };
    let radius = tokens
        .and_then(|t| t.radii.iter().map(|r| r.value.as_str()).find(|v| css::safe_length(v) && v.ends_with("px")))
        .map(|v| {
            let n: f64 = v.trim_end_matches("px").parse().unwrap_or(8.0);
            format!("{}px", n.clamp(0.0, 24.0))
        })
        .unwrap_or_else(|| "8px".into());
    let stack = tokens.and_then(|t| t.fonts.iter().map(|f| f.value.as_str()).find(|f| css::safe_font(f)));
    let font = match stack {
        Some(s) => format!("{s}, system-ui, -apple-system, \"Segoe UI\", sans-serif"),
        None => "system-ui, -apple-system, \"Segoe UI\", Roboto, sans-serif".into(),
    };
    // A Google Fonts link only when the chosen stack actually uses one of the profile's Google fonts.
    let google = tokens.and_then(|t| {
        let used: Vec<&String> = t
            .google_fonts
            .iter()
            .filter(|g| stack.is_some_and(|s| s.to_ascii_lowercase().contains(&g.to_ascii_lowercase())))
            .collect();
        if used.is_empty() {
            return None;
        }
        let families: Vec<String> =
            used.iter().map(|g| format!("family={}:wght@400;600;700", g.replace(' ', "+"))).collect();
        Some(format!("https://fonts.googleapis.com/css2?{}&display=swap", families.join("&")))
    });
    Theme {
        muted: mix(&text, &bg, 0.35),
        surface: mix(&bg, &text, 0.05),
        line: mix(&bg, &text, 0.16),
        bg,
        text,
        accent,
        accent_ink,
        on_accent: on_accent.into(),
        radius,
        font,
        google,
    }
}

fn stylesheet(t: &Theme) -> String {
    format!(
        r#":root{{--bg:{bg};--text:{text};--muted:{muted};--accent:{accent};--ink:{ink};--on-accent:{on};--surface:{surface};--line:{line};--radius:{radius}}}
*{{box-sizing:border-box}}
html{{scroll-behavior:smooth}}
body{{margin:0;background:var(--bg);color:var(--text);font:17px/1.6 {font};-webkit-text-size-adjust:100%}}
.wrap{{width:min(1080px,100% - 40px);margin-inline:auto}}
.skip{{position:absolute;left:-999px;top:0;background:var(--text);color:var(--bg);padding:8px 12px;z-index:10}}
.skip:focus{{left:8px;top:8px}}
a{{color:var(--ink)}}
:focus-visible{{outline:3px solid var(--ink);outline-offset:2px}}
.nav{{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:18px 0}}
.brand{{font-weight:700;font-size:1.1rem}}
.btn{{display:inline-block;background:var(--accent);color:var(--on-accent);text-decoration:none;font:inherit;font-weight:600;padding:10px 18px;border-radius:var(--radius);border:0;cursor:pointer}}
.btn:hover{{filter:brightness(1.08)}}
.btn.big{{padding:14px 26px;font-size:1.05rem}}
.btn:disabled{{opacity:.6;cursor:default}}
.hero{{padding:64px 0 48px}}
h1{{font-size:clamp(2rem,5vw,3.4rem);line-height:1.1;margin:0 0 16px;max-width:20ch}}
.lead{{font-size:1.2rem;color:var(--muted);max-width:60ch;margin:0 0 28px}}
section{{padding:32px 0}}
h2{{font-size:clamp(1.4rem,3vw,2rem);line-height:1.2;margin:0 0 14px}}
h3{{margin:0 0 6px;font-size:1.1rem}}
.grid{{list-style:none;margin:0;padding:0;display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(240px,1fr))}}
.grid li{{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:20px}}
.grid p{{margin:0;color:var(--muted)}}
ol.steps{{padding-left:1.4em;max-width:60ch}}
ol.steps li{{margin:8px 0}}
details{{border-bottom:1px solid var(--line);padding:12px 0;max-width:70ch}}
summary{{cursor:pointer;font-weight:600}}
details p{{margin:8px 0 0;color:var(--muted)}}
.join{{background:var(--surface);border-top:1px solid var(--line);border-bottom:1px solid var(--line)}}
form{{display:grid;gap:12px;max-width:480px}}
label{{display:grid;gap:4px;font-weight:600;font-size:.95rem}}
input,textarea{{font:inherit;color:var(--text);background:var(--bg);border:1px solid var(--muted);border-radius:var(--radius);padding:10px 12px;width:100%}}
.hp{{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}}
.fine{{font-size:.85rem;color:var(--muted);margin:0}}
#form-status{{min-height:1.5em;margin:0;font-weight:600}}
footer{{padding:28px 0;color:var(--muted);font-size:.9rem}}
@media (prefers-reduced-motion:reduce){{html{{scroll-behavior:auto}}}}"#,
        bg = t.bg,
        text = t.text,
        muted = t.muted,
        accent = t.accent,
        ink = t.accent_ink,
        on = t.on_accent,
        surface = t.surface,
        line = t.line,
        radius = t.radius,
        font = t.font,
    )
}

const FORM_SCRIPT: &str = r#"(function(){var f=document.getElementById('lead-form'),s=document.getElementById('form-status');if(!f||!s)return;
var q=new URLSearchParams(location.search);
if(q.get('subscribed')==='1'){s.textContent='Thanks, we received your details.';}else if(q.get('error')==='1'){s.textContent='Something went wrong. Please try again.';}
f.addEventListener('submit',function(e){e.preventDefault();var b=f.querySelector('button[type=submit]');b.disabled=true;s.textContent='Sending...';
var d={};new FormData(f).forEach(function(v,k){d[k]=v;});
fetch('/api/lead',{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify(d)})
.then(function(r){return r.json().catch(function(){return {};}).then(function(j){return {ok:r.ok&&j.ok===true,j:j};});})
.then(function(x){if(x.ok){f.reset();s.textContent='Thanks, we received your details.';}else{s.textContent=(x.j&&x.j.error)||'Something went wrong. Please try again.';}b.disabled=false;})
.catch(function(){s.textContent='Could not reach the server. Please try again.';b.disabled=false;});});})();"#;

fn url_join(base: &str, path: &str) -> String {
    format!("{}{}", base.trim_end_matches('/'), path)
}

/// The complete index.html.
pub fn index_html(c: &Content, tokens: Option<&Tokens>, site: &Site) -> String {
    let t = theme(tokens);
    let name = esc(&site.name);
    let mut head = format!(
        "<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>{title}</title>\n<meta name=\"description\" content=\"{desc}\">\n<meta property=\"og:type\" content=\"website\">\n<meta property=\"og:title\" content=\"{title}\">\n<meta property=\"og:description\" content=\"{desc}\">\n<meta property=\"og:site_name\" content=\"{name}\">\n<meta name=\"twitter:card\" content=\"summary\">\n<meta name=\"twitter:title\" content=\"{title}\">\n<meta name=\"twitter:description\" content=\"{desc}\">\n",
        title = esc(&c.title),
        desc = esc(&c.meta_description),
    );
    if site.canonical {
        let url = esc(&url_join(&site.base_url, "/"));
        head.push_str(&format!("<link rel=\"canonical\" href=\"{url}\">\n<meta property=\"og:url\" content=\"{url}\">\n"));
    }
    if let Some(href) = &t.google {
        head.push_str(&format!(
            "<link rel=\"preconnect\" href=\"https://fonts.googleapis.com\">\n<link rel=\"preconnect\" href=\"https://fonts.gstatic.com\" crossorigin>\n<link rel=\"stylesheet\" href=\"{}\">\n",
            esc(href)
        ));
    }
    let website = serde_json::json!({
        "@context": "https://schema.org", "@type": "WebSite", "name": site.name,
        "url": url_join(&site.base_url, "/"), "description": c.meta_description,
    });
    head.push_str(&format!("<script type=\"application/ld+json\">{}</script>\n", ld_json(&website)));
    if !c.faq.is_empty() {
        let faq = serde_json::json!({
            "@context": "https://schema.org", "@type": "FAQPage",
            "mainEntity": c.faq.iter().map(|f| serde_json::json!({
                "@type": "Question", "name": f.q,
                "acceptedAnswer": {"@type": "Answer", "text": f.a}
            })).collect::<Vec<_>>(),
        });
        head.push_str(&format!("<script type=\"application/ld+json\">{}</script>\n", ld_json(&faq)));
    }
    head.push_str(&format!("<style>\n{}\n</style>", stylesheet(&t)));

    let mut body = String::new();
    body.push_str(&format!(
        "<a class=\"skip\" href=\"#main\">Skip to content</a>\n<header class=\"wrap nav\"><span class=\"brand\">{name}</span><a class=\"btn\" href=\"#join\">{}</a></header>\n<main id=\"main\">\n",
        esc(&c.final_cta.cta_label)
    ));
    body.push_str(&format!(
        "<section class=\"wrap hero\"><h1>{}</h1><p class=\"lead\">{}</p><a class=\"btn big\" href=\"#join\">{}</a></section>\n",
        esc(&c.hero.headline),
        esc(&c.hero.subheadline),
        esc(&c.hero.cta_label)
    ));
    body.push_str(&format!(
        "<section class=\"wrap\" aria-labelledby=\"problem-h\"><h2 id=\"problem-h\">The problem</h2><p>{}</p></section>\n",
        esc(&c.problem)
    ));
    body.push_str("<section class=\"wrap\" aria-labelledby=\"features-h\"><h2 id=\"features-h\">What you get</h2><ul class=\"grid\">");
    for f in &c.features {
        body.push_str(&format!("<li><h3>{}</h3><p>{}</p></li>", esc(&f.title), esc(&f.body)));
    }
    body.push_str("</ul></section>\n");
    if !c.how_it_works.is_empty() {
        body.push_str("<section class=\"wrap\" aria-labelledby=\"how-h\"><h2 id=\"how-h\">How it works</h2><ol class=\"steps\">");
        for s in &c.how_it_works {
            body.push_str(&format!("<li>{}</li>", esc(s)));
        }
        body.push_str("</ol></section>\n");
    }
    if !c.faq.is_empty() {
        body.push_str("<section class=\"wrap\" aria-labelledby=\"faq-h\"><h2 id=\"faq-h\">Questions</h2>");
        for f in &c.faq {
            body.push_str(&format!("<details><summary>{}</summary><p>{}</p></details>", esc(&f.q), esc(&f.a)));
        }
        body.push_str("</section>\n");
    }
    body.push_str(&format!(
        "<section class=\"join\" id=\"join\" aria-labelledby=\"join-h\"><div class=\"wrap\"><h2 id=\"join-h\">{}</h2><p class=\"lead\">{}</p>\n",
        esc(&c.final_cta.headline),
        esc(&c.form.heading)
    ));
    body.push_str("<form id=\"lead-form\" method=\"post\" action=\"/api/lead\">\n");
    body.push_str("<label for=\"lead-email\">Email<input id=\"lead-email\" name=\"email\" type=\"email\" required maxlength=\"254\" autocomplete=\"email\"></label>\n");
    if c.form.collect_name {
        body.push_str("<label for=\"lead-name\">Name<input id=\"lead-name\" name=\"name\" type=\"text\" maxlength=\"200\" autocomplete=\"name\"></label>\n");
    }
    if c.form.collect_message {
        body.push_str("<label for=\"lead-message\">Message<textarea id=\"lead-message\" name=\"message\" rows=\"4\" maxlength=\"2000\"></textarea></label>\n");
    }
    body.push_str("<div class=\"hp\" aria-hidden=\"true\"><label>Leave this field empty<input name=\"company_website\" type=\"text\" tabindex=\"-1\" autocomplete=\"off\"></label></div>\n");
    body.push_str("<input type=\"hidden\" name=\"page\" value=\"/\">\n");
    body.push_str(&format!("<button class=\"btn big\" type=\"submit\">{}</button>\n", esc(&c.form.button_label)));
    body.push_str(&format!(
        "<p class=\"fine\">By submitting this form you agree that we may contact you about {name} using the details you enter.</p>\n<p id=\"form-status\" role=\"status\" aria-live=\"polite\"></p>\n</form></div></section>\n</main>\n<footer class=\"wrap\">&copy; {name}</footer>\n<script>{FORM_SCRIPT}</script>"
    ));
    format!("<!doctype html>\n<html lang=\"en\">\n<head>\n{head}\n</head>\n<body>\n{body}\n</body>\n</html>\n")
}

const SHARE_SCRIPT: &str = r#"(function(){var f=document.getElementById('share-form'),s=document.getElementById('form-status');if(!f||!s)return;
f.addEventListener('submit',function(e){e.preventDefault();var b=f.querySelector('button[type=submit]');b.disabled=true;s.textContent='Sending...';
var d={};new FormData(f).forEach(function(v,k){d[k]=v;});
fetch('/api/testimonial',{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify(d)})
.then(function(r){return r.json().catch(function(){return {};}).then(function(j){return {ok:r.ok&&j.ok===true,j:j};});})
.then(function(x){if(x.ok){f.reset();s.textContent='Thank you, we received it.';}else{s.textContent=(x.j&&x.j.error)||'Something went wrong. Please try again.';}b.disabled=false;})
.catch(function(){s.textContent='Could not reach the server. Please try again.';b.disabled=false;});});})();"#;

/// testimonial.html: the page behind the link the owner sends to ask for a testimonial.
pub fn share_html(tokens: Option<&Tokens>, name: &str) -> String {
    let css = stylesheet(&theme(tokens));
    let name = esc(name);
    format!(
        "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<meta name=\"robots\" content=\"noindex\">\n<title>Tell us about {name}</title>\n<style>\n{css}\n</style>\n</head>\n<body>\n<main class=\"wrap hero\"><h1>Tell us about {name}</h1><p class=\"lead\">A few honest words help a lot.</p>\n<form id=\"share-form\" method=\"post\" action=\"/api/testimonial\">\n<label for=\"t-quote\">What would you say?<textarea id=\"t-quote\" name=\"quote\" rows=\"5\" required maxlength=\"600\"></textarea></label>\n<label for=\"t-name\">Your name<input id=\"t-name\" name=\"name\" required maxlength=\"100\" autocomplete=\"name\"></label>\n<label for=\"t-role\">Your job or business (optional)<input id=\"t-role\" name=\"role\" maxlength=\"100\"></label>\n<div class=\"hp\" aria-hidden=\"true\"><label>Leave this field empty<input name=\"company_website\" type=\"text\" tabindex=\"-1\" autocomplete=\"off\"></label></div>\n<label><span><input type=\"checkbox\" name=\"consent\" value=\"yes\" required style=\"width:auto\"> You may publish my words and name on your website.</span></label>\n<button class=\"btn big\" type=\"submit\">Send</button>\n<p id=\"form-status\" role=\"status\" aria-live=\"polite\"></p>\n</form></main>\n<script>{SHARE_SCRIPT}</script>\n</body>\n</html>\n"
    )
}

/// Put approved testimonials (name, role, quote) above the sign-up section. All text is escaped.
pub fn with_quotes(html: String, quotes: &[(String, String, String)]) -> String {
    if quotes.is_empty() {
        return html;
    }
    let mut section = String::from("<section class=\"wrap\" aria-labelledby=\"said-h\"><h2 id=\"said-h\">What people say</h2><ul class=\"grid\">");
    for (name, role, quote) in quotes {
        let who = if role.is_empty() { esc(name) } else { format!("{}, {}", esc(name), esc(role)) };
        section.push_str(&format!("<li><p>&ldquo;{}&rdquo;</p><h3>{who}</h3></li>", esc(quote)));
    }
    section.push_str("</ul></section>\n");
    html.replacen("<section class=\"join\"", &format!("{section}<section class=\"join\""), 1)
}

pub fn sitemap_xml(base_url: &str) -> String {
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n  <url><loc>{}</loc></url>\n</urlset>\n",
        esc(&url_join(base_url, "/"))
    )
}

pub fn robots_txt(base_url: &str) -> String {
    format!("User-agent: *\nAllow: /\n\nSitemap: {}\n", url_join(base_url, "/sitemap.xml"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::landing::tests::sample;
    use crate::moodboard::css::{Counted, Roles};

    fn site() -> Site {
        Site { name: "Pipe <Pay>".into(), base_url: "https://pipepay.vercel.app".into(), canonical: false }
    }

    #[test]
    fn all_text_is_escaped() {
        let mut c = sample();
        c.hero.headline = "<script>alert(1)</script> & \"x\"".into();
        c.faq[0].a = "</script><img src=x onerror=alert(1)>".into();
        let html = index_html(&c, None, &site());
        assert!(!html.contains("<script>alert(1)"));
        assert!(!html.contains("<img src=x"));
        assert!(html.contains("&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;x&quot;"));
        assert!(html.contains("Pipe &lt;Pay&gt;"));
        // Only the two JSON-LD blocks and the form script may contain "<script".
        assert_eq!(html.matches("<script").count(), 3);
    }

    #[test]
    fn json_ld_parses_and_cannot_close_the_script() {
        let mut c = sample();
        c.faq[0].q = "Is </script> safe?".into();
        let html = index_html(&c, None, &site());
        let blocks: Vec<&str> = html
            .split("<script type=\"application/ld+json\">")
            .skip(1)
            .map(|b| b.split("</script>").next().unwrap())
            .collect();
        assert_eq!(blocks.len(), 2);
        let website: serde_json::Value = serde_json::from_str(blocks[0]).unwrap();
        assert_eq!(website["@type"], "WebSite");
        let faq: serde_json::Value = serde_json::from_str(blocks[1]).unwrap();
        assert_eq!(faq["@type"], "FAQPage");
        assert_eq!(faq["mainEntity"][0]["name"], "Is </script> safe?");
    }

    #[test]
    fn seo_form_and_accessibility_basics() {
        let html = index_html(&sample(), None, &site());
        assert!(html.contains("<html lang=\"en\">") && html.contains("name=\"viewport\""));
        assert!(html.contains("og:title") && html.contains("twitter:card"));
        assert!(!html.contains("rel=\"canonical\""), "no canonical until the URL is known");
        assert!(html.contains("action=\"/api/lead\"") && html.contains("method=\"post\""));
        assert!(html.contains("name=\"company_website\"") && html.contains("tabindex=\"-1\""));
        assert!(html.contains("<label for=\"lead-email\">") && html.contains("type=\"email\" required"));
        assert!(html.contains("may contact you"));
        assert!(!html.contains("name=\"message\""), "message field only when collected");
        let known = Site { canonical: true, ..site() };
        assert!(index_html(&sample(), None, &known).contains("<link rel=\"canonical\" href=\"https://pipepay.vercel.app/\">"));
        assert!(!html.contains("fonts.googleapis.com"));
        assert!(!html.contains("http://") && !html.contains("src=\"http"));
    }

    #[test]
    fn theme_uses_tokens_but_never_unsafe_ones() {
        let tokens = Tokens {
            roles: Roles { background: Some("#101820".into()), text: Some("#111111".into()), accent: Some("#ffcc00".into()), note: String::new() },
            fonts: vec![Counted { value: "Inter, sans-serif".into(), count: 3 }],
            google_fonts: vec!["Inter".into(), "Unused".into()],
            radii: vec![Counted { value: "9999px".into(), count: 1 }],
            ..Default::default()
        };
        let html = index_html(&sample(), Some(&tokens), &site());
        assert!(html.contains("--bg:#101820"));
        assert!(html.contains("--text:#f5f5f5"), "unreadable text color is replaced");
        assert!(html.contains("--accent:#ffcc00") && html.contains("--on-accent:#111111"));
        assert!(html.contains("--radius:24px"));
        assert!(html.contains("family=Inter:wght@400;600;700&amp;display=swap") && !html.contains("Unused"));
        let hostile = Tokens {
            roles: Roles { background: Some("red;}</style>".into()), ..Default::default() },
            fonts: vec![Counted { value: "x;}</style><script>".into(), count: 1 }],
            ..Default::default()
        };
        let html = index_html(&sample(), Some(&hostile), &site());
        assert!(!html.contains("</style><script>") && html.contains("--bg:#ffffff"));
    }

    #[test]
    fn sitemap_and_robots() {
        assert!(sitemap_xml("https://a.vercel.app/").contains("<loc>https://a.vercel.app/</loc>"));
        let robots = robots_txt("https://a.vercel.app");
        assert!(robots.contains("Allow: /") && robots.contains("Sitemap: https://a.vercel.app/sitemap.xml"));
    }
}
