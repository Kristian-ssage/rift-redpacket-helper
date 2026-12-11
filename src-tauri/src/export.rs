use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use tauri::Manager;

fn validate_json(content: &str) -> Result<(), String> {
    serde_json::from_str::<serde_json::Value>(content)
        .map(|_| ())
        .map_err(|error| format!("战绩 JSON 格式错误：{error}"))
}

fn safe_stem(filename: &str) -> String {
    let without_traversal = filename.replace("..", "");
    let name = without_traversal.trim();
    let stem = match name.get(name.len().saturating_sub(5)..) {
        Some(extension) if extension.eq_ignore_ascii_case(".json") => &name[..name.len() - 5],
        _ => name,
    };
    let safe: String = stem.chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(*c, '-' | '_'))
        .take(72)
        .collect();
    let upper = safe.to_ascii_uppercase();
    let reserved = matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (upper.len() == 4 && (upper.starts_with("COM") || upper.starts_with("LPT"))
            && upper.as_bytes()[3].is_ascii_digit());
    if safe.is_empty() || reserved { "match".to_string() } else { safe }
}

fn verify_saved_json(saved: &str, expected: &str) -> Result<(), String> {
    validate_json(saved)?;
    if saved.as_bytes() != expected.as_bytes() {
        return Err("战绩回读内容与原文不一致。".to_string());
    }
    Ok(())
}

fn write_unique_json(dir: &Path, filename: &str, content: &str) -> Result<PathBuf, String> {
    validate_json(content)?;
    fs::create_dir_all(dir).map_err(|error| format!("无法创建下载文件夹：{error}"))?;
    let absolute = if dir.is_absolute() {
        dir.to_path_buf()
    } else {
        std::env::current_dir().map_err(|error| error.to_string())?.join(dir)
    };
    let stem = safe_stem(filename);
    for suffix in 1..=10_000 {
        let name = if suffix == 1 { format!("{stem}.json") } else { format!("{stem}-{suffix}.json") };
        let path = absolute.join(name);
        let mut file = match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists || path.exists() => continue,
            Err(error) => return Err(format!("无法保存战绩：{error}")),
        };
        let written = file.write_all(content.as_bytes()).and_then(|_| file.sync_all());
        drop(file);
        let checked = written.map_err(|error| format!("战绩写入失败：{error}"))
            .and_then(|_| fs::read_to_string(&path).map_err(|error| format!("无法回读战绩：{error}")))
            .and_then(|saved| verify_saved_json(&saved, content));
        if let Err(error) = checked {
            if let Err(cleanup_error) = fs::remove_file(&path) {
                return Err(format!("{error} 无法移除未验证的文件：{cleanup_error}"));
            }
            return Err(error);
        }
        return Ok(path);
    }
    Err("同名战绩过多，请更换文件名。".to_string())
}

#[tauri::command]
pub fn save_anonymized_json(app: tauri::AppHandle, filename: String, content: String) -> Result<String, String> {
    let downloads = app.path().download_dir().ok()
        .or_else(|| std::env::var_os("USERPROFILE").map(|profile| PathBuf::from(profile).join("Downloads")))
        .unwrap_or_else(std::env::temp_dir);
    write_unique_json(&downloads.join("峡谷红包局"), &filename, &content)
        .map(|path| path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn strips_paths_and_reserved_windows_names() {
        assert_eq!(safe_stem("../../a\\b:?.JSON"), "ab");
        assert_eq!(safe_stem("CON.json"), "match");
        assert_eq!(safe_stem("战绩.json"), "match");
        assert_eq!(safe_stem(&"a".repeat(100)).len(), 72);
    }

    #[test]
    fn rejects_invalid_json() {
        assert!(validate_json("").is_err());
        assert!(validate_json("{").is_err());
        assert!(validate_json(r#"{"players":[]}"#).is_ok());
    }

    #[test]
    fn read_back_must_match_exact_bytes_even_if_both_are_valid_json() {
        assert!(verify_saved_json(r#"["胜"]"#, r#"["胜"]"#).is_ok());
        assert!(verify_saved_json(r#"["负"]"#, r#"["胜"]"#).unwrap_err().contains("与原文不一致"));
        assert!(verify_saved_json("[1]\n", "[1]").is_err());
        assert!(verify_saved_json("[", "[").is_err());
    }

    #[test]
    fn creates_distinct_paths_and_preserves_previous_content() {
        let instant = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("rift-export-{}-{instant}", std::process::id()));
        let first = write_unique_json(&dir, "round.json", "[1]").unwrap();
        let second = write_unique_json(&dir, "round.json", "[2]").unwrap();
        let third = write_unique_json(&dir, "round.json", "[3]").unwrap();
        assert_eq!(second.file_name().unwrap().to_str(), Some("round-2.json"));
        assert_eq!(third.file_name().unwrap().to_str(), Some("round-3.json"));
        assert_eq!(fs::read_to_string(first).unwrap(), "[1]");
        assert!(write_unique_json(&dir, "invalid.json", "[").is_err());
        assert!(!dir.join("invalid.json").exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
