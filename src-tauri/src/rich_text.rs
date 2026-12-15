//! Turns Google Calendar event descriptions into plain-text task notes.
//!
//! Descriptions written in Calendar's editor are HTML (`<br>`, `<b>`, lists,
//! links); ones written by other apps are often plain text. Both come out as
//! readable plain text.

/// Longest note kept from a description; meeting invites can be very long.
const MAX_CHARS: usize = 2000;

/// Plain text for a description: line breaks and list items kept, links kept as
/// "text (url)", other tags dropped, entities decoded, and long text shortened.
pub fn description_to_notes(description: &str) -> String {
    let text = if looks_like_html(description) {
        html_to_text(description)
    } else {
        decode_entities(description)
    };
    shorten(&tidy(&text), MAX_CHARS)
}

/// Whether the text has a tag in it, like "<br>" or "</b>" (not just "a < b").
fn looks_like_html(text: &str) -> bool {
    text.match_indices('<').any(|(i, _)| {
        text[i + 1..]
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic() || c == '/')
    })
}

fn html_to_text(html: &str) -> String {
    let mut out = String::new();
    // Open links: (href, where the link's text starts in `out`).
    let mut links: Vec<(Option<String>, usize)> = Vec::new();
    let mut rest = html;

    while let Some(start) = rest.find('<') {
        out.push_str(&decode_entities(&rest[..start]));
        let after = &rest[start + 1..];
        let is_tag = after.chars().next().is_some_and(|c| c.is_ascii_alphabetic() || c == '/' || c == '!');
        let Some(end) = after.find('>').filter(|_| is_tag) else {
            out.push('<'); // a lone "<", not a tag
            rest = after;
            continue;
        };
        let tag = &after[..end];
        rest = &after[end + 1..];

        let closing = tag.starts_with('/');
        let name: String = tag
            .trim_start_matches('/')
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric())
            .collect::<String>()
            .to_ascii_lowercase();
        match (name.as_str(), closing) {
            ("br", _) => out.push('\n'),
            ("p" | "div" | "ul" | "ol" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "tr", _) => {
                out.push('\n')
            }
            ("li", false) => out.push_str("\n- "),
            ("a", false) => links.push((attribute(tag, "href"), out.len())),
            ("a", true) => {
                if let Some((Some(href), text_start)) = links.pop() {
                    let text = out[text_start..].trim().to_string();
                    if text.is_empty() {
                        out.push_str(&href);
                    } else if !same_link(&text, &href) {
                        out.push_str(&format!(" ({href})"));
                    }
                }
            }
            _ => {} // formatting like <b> and <span>: keep just the text
        }
    }
    out.push_str(&decode_entities(rest));
    out
}

/// Whether link text just repeats the URL (as Calendar does for pasted links).
fn same_link(text: &str, href: &str) -> bool {
    let bare = |s: &str| {
        s.trim_start_matches("mailto:")
            .trim_start_matches("https://")
            .trim_start_matches("http://")
            .trim_end_matches('/')
            .to_ascii_lowercase()
    };
    bare(text) == bare(href)
}

/// The value of `name="…"` (or '…') in a tag.
fn attribute(tag: &str, name: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let mut search = 0;
    while let Some(found) = lower[search..].find(name) {
        let at = search + found;
        search = at + name.len();
        // Must be a whole attribute name, followed by "=".
        if at > 0 && !lower.as_bytes()[at - 1].is_ascii_whitespace() {
            continue;
        }
        let value = tag[search..].trim_start().strip_prefix('=')?.trim_start();
        let quote = value.chars().next()?;
        let value = if quote == '"' || quote == '\'' {
            let inner = &value[1..];
            &inner[..inner.find(quote)?]
        } else {
            value.split(|c: char| c.is_whitespace() || c == '>').next()?
        };
        return Some(decode_entities(value));
    }
    None
}

fn decode_entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        rest = &rest[amp..];
        let decoded = rest[1..].find(';').filter(|&end| end <= 10).and_then(|end| {
            let entity = &rest[1..=end];
            let c = match entity {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some(' '),
                _ => {
                    let number = entity.strip_prefix('#')?;
                    let code = match number.strip_prefix(['x', 'X']) {
                        Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                        None => number.parse().ok()?,
                    };
                    char::from_u32(code)
                }
            }?;
            Some((c, end + 2))
        });
        match decoded {
            Some((c, len)) => {
                out.push(c);
                rest = &rest[len..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// Trims each line's end, allows at most one blank line in a row, and trims the whole.
fn tidy(text: &str) -> String {
    let mut lines: Vec<&str> = Vec::new();
    for line in text.lines().map(str::trim_end) {
        if line.trim().is_empty() && lines.last().is_none_or(|last| last.trim().is_empty()) {
            continue;
        }
        lines.push(line);
    }
    lines.join("\n").trim().to_string()
}

fn shorten(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let cut: String = text.chars().take(max - 1).collect();
    format!("{}…", cut.trim_end())
}

#[cfg(test)]
mod tests {
    use super::description_to_notes as notes;

    #[test]
    fn plain_text_is_kept() {
        assert_eq!(notes("Agenda:\n1. Intro\n\n\n\n2. Q&A  \n"), "Agenda:\n1. Intro\n\n2. Q&A");
        assert_eq!(notes("if a < b then"), "if a < b then");
        assert_eq!(notes(""), "");
    }

    #[test]
    fn calendar_html_becomes_text() {
        assert_eq!(
            notes("Bring <b>slides</b><br>and the &quot;Q3&quot; numbers&nbsp;&amp; notes<br/>Thanks!"),
            "Bring slides\nand the \"Q3\" numbers & notes\nThanks!"
        );
        assert_eq!(notes("<ul><li>One</li><li>Two</li></ul>Done"), "- One\n- Two\nDone");
        assert_eq!(notes("<p>First</p><p>Second</p>"), "First\n\nSecond");
        assert_eq!(notes("caf&#233; &#x1F345;"), "café 🍅");
        assert_eq!(notes("a &unknown; b & c"), "a &unknown; b & c");
    }

    #[test]
    fn links_keep_their_urls() {
        assert_eq!(
            notes(r#"Join <a href="https://meet.google.com/abc-defg-hij">the meeting</a>"#),
            "Join the meeting (https://meet.google.com/abc-defg-hij)"
        );
        // Pasted links show the URL as the text; don't repeat it.
        assert_eq!(
            notes(r#"<a href="https://zoom.us/j/123">https://zoom.us/j/123</a>"#),
            "https://zoom.us/j/123"
        );
        assert_eq!(notes(r#"<a href='mailto:jo@example.com'>jo@example.com</a>"#), "jo@example.com");
        assert_eq!(notes(r#"<a href="https://x.dev?a=1&amp;b=2"></a>"#), "https://x.dev?a=1&b=2");
        assert_eq!(notes(r#"<a data-href="no" href="https://x.dev">X</a>"#), "X (https://x.dev)");
    }

    #[test]
    fn long_descriptions_are_shortened() {
        let long = notes(&"word ".repeat(1000));
        assert_eq!(long.chars().count(), super::MAX_CHARS);
        assert!(long.ends_with('…'));
    }
}
