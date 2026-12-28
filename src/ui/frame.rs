//! The HTML document around every page: head, header and main column.

use slopkit_ui::{ColorMode, Theme, head};
use topcoat::{
    Result,
    asset::asset,
    context::{Cx, context},
    view::{Child, View, component, view},
};

use super::{brand::footer, header::header};
use crate::config::Config;

/// The clerk-js build every page loads from the instance's Frontend API. It
/// keeps the session token fresh and drives the sign-in screens.
pub const CLERK_JS_VERSION: &str = "6.50.1";

/// The modules in the header's actions (`super::header`). They render-block,
/// so every page paints them upgraded; otherwise each navigation's view
/// transition fades into their fallback layout and the avatar and name blink.
const HEADER_MODULES: &[&str] = &["@slopkit/media/vk-avatar.js", "@slopkit/forms/vk-button.js"];

/// The other components the hub renders, and nothing else of the library:
/// a component missing here stays un-upgraded, so the test below compares this
/// list with the markup in `src/` and `assets/`.
const COMPONENT_MODULES: &[&str] = &[
    "@slopkit/communication/vk-comment.js",
    "@slopkit/communication/vk-comment-thread.js",
    "@slopkit/communication/vk-reactions.js",
    "@slopkit/communication/vk-room-message.js",
    "@slopkit/data-display/vk-board.js",
    "@slopkit/data-display/vk-board-column.js",
    "@slopkit/data-display/vk-card.js",
    "@slopkit/data-display/vk-empty.js",
    "@slopkit/data-display/vk-sortable.js",
    "@slopkit/data-display/vk-table.js",
    "@slopkit/editor/vk-markdown-editor.js",
    "@slopkit/feedback/vk-alert.js",
    "@slopkit/feedback/vk-badge.js",
    "@slopkit/feedback/vk-callout.js",
    "@slopkit/feedback/vk-spinner.js",
    "@slopkit/feedback/vk-tag.js",
    "@slopkit/forms/vk-checkbox.js",
    "@slopkit/forms/vk-chip-select.js",
    "@slopkit/forms/vk-combobox.js",
    "@slopkit/forms/vk-input.js",
    "@slopkit/forms/vk-otp.js",
    "@slopkit/forms/vk-score.js",
    "@slopkit/forms/vk-segmented.js",
    "@slopkit/forms/vk-select.js",
    "@slopkit/forms/vk-textarea.js",
    "@slopkit/forms/vk-vote.js",
    "@slopkit/layout/vk-page-header.js",
    "@slopkit/media/vk-icon.js",
    "@slopkit/navigation/vk-sidebar.js",
    "@slopkit/navigation/vk-tabs.js",
    "@slopkit/typography/vk-link.js",
];

/// Renders the document with `child` in `<main>`.
#[component]
pub async fn frame(cx: &Cx, #[default] child: Child<'_>) -> Result<impl View> {
    let config = context::<Config>(cx);
    let clerk = &config.clerk;
    let clerk_js = format!(
        "{}/npm/@clerk/clerk-js@{CLERK_JS_VERSION}/dist/clerk.browser.js",
        clerk.frontend_api_url()
    );
    Ok(view! {
        <!DOCTYPE html>
        <html lang="en" data-vk-theme=(ColorMode::Dark.as_str())>
            <head>
                topcoat::metadata::tags()
                <link rel="icon" href=(asset!("assets/meta/favicon.svg")) type="image/svg+xml">
                <link rel="apple-touch-icon" href=(asset!("assets/meta/apple-touch-icon.png"))>
                // The hub theme: the slopkit.dev cyan and Bricolage Grotesque.
                head(
                    theme: Theme::Slopkit,
                    stylesheet: asset!("assets/hub.css"),
                    modules: COMPONENT_MODULES,
                    blocking: HEADER_MODULES,
                )
                <link rel="stylesheet" href=(asset!("assets/brand.css"))>
                <script type="module" src=(asset!("assets/brand.js"))></script>
                <script defer=(true) crossorigin="anonymous" src=(clerk_js.as_str())
                    data-clerk-publishable-key=(clerk.publishable_key.as_str())></script>
                <script type="module" src=(asset!("assets/auth.js"))></script>
                <script type="module" src=(asset!("assets/suggestions.js"))></script>
                <script type="module" src=(asset!("assets/chat.js"))></script>
                <script type="module" src=(asset!("assets/comments.js"))></script>
                <script type="module" src=(asset!("assets/uploads.js"))></script>
                // Page views (crate::analytics), served from the hub itself.
                if let Some(analytics) = &config.analytics {
                    <script defer=(true) src=(asset!("assets/vendor/slopkit-web-analytics.js"))></script>
                    <script defer=(true) src=(asset!("assets/analytics.js"))
                        data-host=(analytics.host.as_str())
                        data-write-key=(analytics.write_key.as_str())></script>
                }
                topcoat::dev::script()
            </head>
            <body class="sk-page">
                <a class="skip" href="#main">"Skip to content"</a>
                header()
                <main id="main" class="page sk-main">(child)</main>
                footer()
            </body>
        </html>
    })
}

#[cfg(test)]
mod tests {
    use std::{
        collections::BTreeSet,
        fs,
        path::{Path, PathBuf},
    };

    use super::{COMPONENT_MODULES, HEADER_MODULES};

    /// Components that others render without importing them.
    const RENDERED_BY_OTHERS: &[&str] = &["vk-spinner"]; // vk-button, while loading

    /// Every file under `dir`, without the wrappers in `src/components`: a
    /// wrapper counts once something calls it.
    fn files(dir: &Path) -> Vec<PathBuf> {
        fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|path| !path.ends_with("src/components"))
            .flat_map(|path| {
                if path.is_dir() {
                    files(&path)
                } else {
                    vec![path]
                }
            })
            .collect()
    }

    /// The `vk-*` tags `source` renders: `vk_button(…)` and `<vk-button` in
    /// Rust, `el('vk-button', …)`, `createElement('vk-button')` and
    /// `<vk-button` in the scripts.
    fn tags(source: &str) -> BTreeSet<String> {
        let name = |rest: &str| -> String {
            rest.chars()
                .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
                .collect()
        };
        let mut found = BTreeSet::new();
        for line in source.lines().map(str::trim_start) {
            if line.starts_with("//") {
                continue;
            }
            for (at, _) in line.match_indices("vk") {
                let (before, tag) = (&line[..at], name(&line[at..]));
                let call = tag.starts_with("vk_") && line[at + tag.len()..].starts_with('(');
                let markup = ["<", "el('", "createElement('"]
                    .iter()
                    .any(|opening| before.ends_with(opening));
                if call || (markup && tag.starts_with("vk-")) {
                    found.insert(tag.replace('_', "-"));
                }
            }
        }
        found
    }

    #[test]
    fn tags_are_found_in_every_form() {
        let source = r#"
            // <vk-panel> in a comment
            vk_chip_select(attrs)
            use components::vk_text::vk_text;
            "<vk-comment id=1>"
            el('vk-badge', {}), document.createElement('vk-icon')
            addEventListener('vk-upload', f)
        "#;
        let expected = ["vk-badge", "vk-chip-select", "vk-comment", "vk-icon"];
        assert_eq!(tags(source), expected.map(String::from).into());
    }

    #[test]
    fn every_page_loads_the_components_the_hub_renders() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let mut rendered: BTreeSet<String> =
            RENDERED_BY_OTHERS.iter().map(ToString::to_string).collect();
        for path in [files(&root.join("src")), files(&root.join("assets"))].concat() {
            if path.extension().is_some_and(|e| e == "rs" || e == "js") {
                let source = fs::read_to_string(path).unwrap();
                let shipped = source.split("\nmod tests {").next().unwrap();
                rendered.append(&mut tags(shipped));
            }
        }
        let loaded: BTreeSet<String> = HEADER_MODULES
            .iter()
            .chain(COMPONENT_MODULES)
            .map(|module| {
                let file = module.rsplit('/').next().unwrap();
                file.trim_end_matches(".js").to_owned()
            })
            .collect();
        assert_eq!(
            loaded, rendered,
            "left: HEADER_MODULES and COMPONENT_MODULES, right: rendered in src/ and assets/"
        );
    }
}
