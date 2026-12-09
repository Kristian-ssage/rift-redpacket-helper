use std::io::Write;
use std::process::{Command, Stdio};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 原生剪贴板写入：Windows 使用带 BOM 的 UTF-16LE 写入 clip.exe，确保中文不乱码且不弹黑框。
#[tauri::command]
pub fn clipboard_write_text(text: String) -> Result<bool, String> {
    write_system_clipboard(&text)
}

pub fn write_system_clipboard(text: &str) -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    {
        let mut child = Command::new("clip.exe")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("clip_spawn_failed: {e}"))?;

        if let Some(mut stdin) = child.stdin.take() {
            let mut bytes = Vec::with_capacity(2 + text.len() * 2);
            bytes.extend_from_slice(&[0xFF, 0xFE]); // UTF-16LE BOM
            for unit in text.encode_utf16() {
                bytes.extend_from_slice(&unit.to_le_bytes());
            }
            stdin
                .write_all(&bytes)
                .map_err(|e| format!("clip_write_failed: {e}"))?;
        }

        let status = child
            .wait()
            .map_err(|e| format!("clip_wait_failed: {e}"))?;
        return Ok(status.success());
    }

    #[cfg(target_os = "macos")]
    {
        let mut child = Command::new("pbcopy")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("pbcopy_spawn_failed: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(text.as_bytes())
                .map_err(|e| format!("pbcopy_write_failed: {e}"))?;
        }
        let status = child
            .wait()
            .map_err(|e| format!("pbcopy_wait_failed: {e}"))?;
        return Ok(status.success());
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = text;
        Ok(false)
    }
}
