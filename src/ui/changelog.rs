//! Parts that show Changelogs: a release with its notes
//! (COMPONENTS.md "Changelog release") and the short feed of recent changes.

use chrono::NaiveDate;
use topcoat::{
    Result,
    context::Cx,
    view::{Unescaped, View, attributes, component, view},
};

use crate::{
    changelog::{Entry, Stale},
    components::{
        vk_callout::{VkCalloutVariant, vk_callout},
        vk_icon::vk_icon,
    },
    ui::{
        project::{NameStyle, project_name},
        suggestion::{project_url, suggestion_url},
    },
};

/// `29 Nov 2026`.
pub fn long_date(date: NaiveDate) -> String {
    date.format("%-d %b %Y").to_string()
}

/// `29 Nov`.
pub fn short_date(date: NaiveDate) -> String {
    date.format("%-d %b").to_string()
}

/// Releases, each with its version and date beside its notes. With
/// `show_project`, each also names its Project and links to it.
#[component]
pub async fn release_list(cx: &Cx, entries: Vec<Entry>, show_project: bool) -> Result<impl View> {
    Ok(view! {
        <div class="releases">
            for entry in &entries {
                <article class="release" aria-label=(format!("{} {}", entry.project_name, entry.version_label()))>
                    <div class="release__side">
                        if show_project {
                            <span class="release__project">
                                project_name(slug: entry.project_slug.clone(), name: entry.project_name.clone(),
                                    href: Some(project_url(&entry.project_slug)), style: NameStyle::Bold)
                            </span>
                        }
                        <span class="release__ver">
                            if let Some(url) = &entry.url {
                                <a href=(url.as_str()) rel="noopener">(entry.version_label())</a>
                            } else {
                                (entry.version_label())
                            }
                        </span>
                        if let Some(date) = entry.released_on {
                            <time datetime=(date.to_string())>(long_date(date))</time>
                        } else if entry.version.is_none() {
                            <span>"Not released yet"</span>
                        }
                    </div>
                    <div class="cl">
                        if !entry.shipped.is_empty() {
                            <div class="shipped-box">
                                <h3>"Shipped suggestions"</h3>
                                <ul>
                                    for s in &entry.shipped {
                                        <li>
                                            <a href=(suggestion_url(s.id))>
                                                vk_icon(attrs: attributes! { name="rocket" size="14" })
                                                <span class="shipped-box__title">(s.title.as_str())</span>
                                                <span class="mono shipped-box__votes" aria-label=(format!("{} votes", s.votes))>
                                                    vk_icon(attrs: attributes! { name="arrow_up" size="12" })
                                                    (s.votes.to_string())
                                                </span>
                                            </a>
                                        </li>
                                    }
                                </ul>
                            </div>
                        }
                        (Unescaped::new_unchecked(entry.html.clone()))
                    </div>
                </article>
            }
        </div>
    })
}

/// Recent changes as a compact feed: Project (with `show_project`),
/// version, date and the first line of the notes.
#[component]
pub async fn changes_feed(cx: &Cx, entries: Vec<Entry>, show_project: bool) -> Result<impl View> {
    Ok(view! {
        <ul class="feed">
            for entry in &entries {
                <li>
                    <div class="feed__head">
                        if show_project {
                            project_name(slug: entry.project_slug.clone(), name: entry.project_name.clone(),
                                href: Some(project_url(&entry.project_slug)), style: NameStyle::Bold)
                        }
                        <span class="mono">(entry.version_label())</span>
                        if let Some(date) = entry.released_on {
                            <time datetime=(date.to_string())>(short_date(date))</time>
                        }
                    </div>
                    if !entry.summary.is_empty() {
                        <p>(Unescaped::new_unchecked(entry.summary.clone()))</p>
                    }
                </li>
            }
        </ul>
    })
}

/// "Pot", "Pot and Hunt", "Pot, Hunt and Jetlag", "Pot, Hunt and 4 others".
fn names(stale: &[&Stale]) -> String {
    let names: Vec<&str> = stale.iter().map(|s| s.name.as_str()).collect();
    match names.as_slice() {
        [] => String::new(),
        [one] => (*one).to_owned(),
        [most @ .., last] if names.len() <= 4 => format!("{} and {last}", most.join(", ")),
        [a, b, rest @ ..] => format!("{a}, {b} and {} others", rest.len()),
    }
}

/// What a reader is told while release notes may be behind: which Projects
/// and since when. Those never read have no "since", so they come apart.
pub fn stale_text(stale: &[Stale]) -> String {
    let (read, never): (Vec<&Stale>, Vec<&Stale>) = stale.iter().partition(|s| s.since.is_some());
    let mut text = Vec::new();
    if let Some(oldest) = read.iter().filter_map(|s| s.since).min() {
        text.push(format!(
            "Newer releases of {} may be missing. Mob last read these notes on {} and keeps trying.",
            names(&read),
            long_date(oldest.date_naive())
        ));
    }
    if !never.is_empty() {
        text.push(format!(
            "Mob could not read the release notes of {} yet and keeps trying.",
            names(&never)
        ));
    }
    text.join(" ")
}

/// Says that release notes may be behind; nothing while all are fresh.
#[component]
pub async fn stale_notice(cx: &Cx, stale: Vec<Stale>) -> Result<impl View> {
    Ok(view! {
        if !stale.is_empty() {
            vk_callout(variant: VkCalloutVariant::Muted, attrs: attributes! { icon="alert_circle" class="cl-stale" role="status" },
                (stale_text(&stale))
            )
        }
    })
}

/// `just now`, `5 min ago`, `3 h ago`, `2 days ago`.
pub fn ago(when: chrono::DateTime<chrono::Utc>) -> String {
    let minutes = (chrono::Utc::now() - when).num_minutes();
    match minutes {
        ..1 => "just now".to_owned(),
        1..60 => format!("{minutes} min ago"),
        60..2880 => format!("{} h ago", minutes / 60),
        _ => format!("{} days ago", minutes / 1440),
    }
}

#[cfg(test)]
mod tests {
    use chrono::{TimeZone as _, Utc};

    use super::*;

    fn stale(name: &str, day: Option<u32>) -> Stale {
        Stale {
            slug: name.to_lowercase(),
            name: name.to_owned(),
            since: day.map(|d| Utc.with_ymd_and_hms(2026, 12, d, 7, 22, 0).unwrap()),
        }
    }

    #[test]
    fn the_notice_names_the_projects_and_the_oldest_read() {
        assert_eq!(
            stale_text(&[stale("Pot", Some(12)), stale("Hunt", Some(10))]),
            "Newer releases of Pot and Hunt may be missing. Mob last read these notes on 10 Dec 2026 and keeps trying."
        );
        let never = "Mob could not read the release notes of Gawk yet and keeps trying.";
        assert_eq!(stale_text(&[stale("Gawk", None)]), never);
        assert_eq!(
            stale_text(&[stale("Pot", Some(10)), stale("Gawk", None)]),
            format!(
                "Newer releases of Pot may be missing. Mob last read these notes on 10 Dec 2026 and keeps trying. {never}"
            )
        );
    }

    #[test]
    fn a_long_list_of_projects_is_cut_short() {
        let all: Vec<Stale> = ["Pot", "Hunt", "Jetlag", "Decoy", "Rig"]
            .map(|n| stale(n, Some(10)))
            .to_vec();
        let all: Vec<&Stale> = all.iter().collect();
        assert_eq!(names(&all[..1]), "Pot");
        assert_eq!(names(&all[..4]), "Pot, Hunt, Jetlag and Decoy");
        assert_eq!(names(&all), "Pot, Hunt and 3 others");
    }
}
