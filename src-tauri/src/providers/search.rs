//! Busca de músicas na página do provedor, a partir da paleta de comandos.

use tauri::Url;

use crate::protocol::ProviderId;

const MAX_QUERY_CHARS: usize = 200;

/// Espaços normalizados e tamanho limitado; `None` se não sobrar nada para buscar.
pub fn clean_query(raw: &str) -> Option<String> {
    let words: Vec<&str> = raw.split_whitespace().collect();
    let query: String = words.join(" ").chars().take(MAX_QUERY_CHARS).collect();
    (!query.is_empty()).then_some(query)
}

/// Endereço da busca. `current` é a página aberta: mantém variações regionais do site
/// (ex.: `music.amazon.com.br`), onde está a sessão do usuário.
pub fn search_url(provider: ProviderId, query: &str, current: Option<&Url>) -> Option<Url> {
    enum Form {
        /// `/search/<busca>`
        Path,
        /// `<caminho>?<parâmetro>=<busca>`
        Query(&'static str, &'static str),
    }
    let (hosts, form): (&[&str], Form) = match provider {
        ProviderId::Spotify => (&["open.spotify.com"], Form::Path),
        ProviderId::Youtube => (&["www.youtube.com"], Form::Query("/results", "search_query")),
        ProviderId::YoutubeMusic => (&["music.youtube.com"], Form::Query("/search", "q")),
        ProviderId::AppleMusic => (&["music.apple.com"], Form::Query("/search", "term")),
        ProviderId::AmazonMusic => (&["music.amazon.com", "music.amazon.com.br"], Form::Path),
        ProviderId::Tidal => (&["tidal.com", "listen.tidal.com"], Form::Query("/search", "q")),
        ProviderId::Deezer => (&["www.deezer.com"], Form::Path),
        ProviderId::Soundcloud => (&["soundcloud.com"], Form::Query("/search", "q")),
        // O Qobuz não aceita o texto da busca pelo endereço.
        ProviderId::Qobuz | ProviderId::OsMedia | ProviderId::Local => return None,
    };
    let host = current
        .and_then(Url::host_str)
        .and_then(|open| hosts.iter().find(|host| **host == open))
        .unwrap_or(&hosts[0]);
    let mut url = Url::parse(&format!("https://{host}")).ok()?;
    match form {
        Form::Path => {
            url.path_segments_mut().ok()?.clear().push("search").push(query);
        }
        Form::Query(path, param) => {
            url.set_path(path);
            url.query_pairs_mut().append_pair(param, query);
        }
    }
    Some(url)
}

/// Script que abre a busca dentro da página. Os textos entram como JSON, nunca como código.
pub fn search_script(url: &Url, query: &str) -> String {
    let js = |text: &str| serde_json::Value::from(text).to_string();
    format!("{}({}, {});", include_str!("search.js").trim_end(), js(url.as_str()), js(query))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(provider: ProviderId, query: &str) -> String {
        search_url(provider, query, None).unwrap().to_string()
    }

    #[test]
    fn builds_the_search_address_of_each_site() {
        assert_eq!(url(ProviderId::Spotify, "daft punk"), "https://open.spotify.com/search/daft%20punk");
        assert_eq!(
            url(ProviderId::Youtube, "daft punk"),
            "https://www.youtube.com/results?search_query=daft+punk"
        );
        assert_eq!(url(ProviderId::YoutubeMusic, "a&b=c"), "https://music.youtube.com/search?q=a%26b%3Dc");
        assert_eq!(url(ProviderId::Spotify, "AC/DC?"), "https://open.spotify.com/search/AC%2FDC%3F");
        assert!(search_url(ProviderId::Qobuz, "x", None).is_none());
    }

    #[test]
    fn keeps_the_regional_site_but_not_unrelated_pages() {
        let find = |current: &str| {
            let current = Url::parse(current).unwrap();
            search_url(ProviderId::AmazonMusic, "x", Some(&current)).unwrap().to_string()
        };
        assert_eq!(find("https://music.amazon.com.br/home"), "https://music.amazon.com.br/search/x");
        assert_eq!(find("https://www.amazon.com/ap/signin"), "https://music.amazon.com/search/x");
    }

    #[test]
    fn query_is_cleaned_and_cannot_become_code() {
        assert_eq!(clean_query("  daft \n punk "), Some("daft punk".to_string()));
        assert_eq!(clean_query(" \t"), None);
        assert_eq!(clean_query(&"é".repeat(500)).unwrap().chars().count(), MAX_QUERY_CHARS);

        let query = "\"); alert(1); (\"";
        let script = search_script(&search_url(ProviderId::Spotify, query, None).unwrap(), query);
        assert!(script.ends_with(r#""\"); alert(1); (\"");"#));
    }
}
