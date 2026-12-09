use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Mutex;
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::Message;

pub const KOOK_MESSAGE_CREATE_URL: &str = "https://www.kookapp.cn/api/v3/message/create";
pub const KOOK_MESSAGE_UPDATE_URL: &str = "https://www.kookapp.cn/api/v3/message/update";
const KOOK_GATEWAY_URL: &str = "https://www.kookapp.cn/api/v3/gateway/index?compress=0";
const DEFAULT_TIMEOUT_MS: u64 = 8_000;

pub fn is_allowed_kook_post_url(url: &str) -> bool {
    url == KOOK_MESSAGE_CREATE_URL || url == KOOK_MESSAGE_UPDATE_URL
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KookHttpResponse {
    pub ok: bool,
    pub status: u16,
    pub retry_after: Option<String>,
    pub rate_limit_reset: Option<String>,
    pub json: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KookWsStatusEvent {
    pub connected: bool,
    pub reason: Option<String>,
}

pub struct KookWsState {
    task: Mutex<Option<JoinHandle<()>>>,
}

impl Default for KookWsState {
    fn default() -> Self {
        Self {
            task: Mutex::new(None),
        }
    }
}

/// 严格白名单 KOOK 官方 HTTPS POST 代理：绝不跟随重定向、绝不向错误或日志输出 Bot Token。
#[tauri::command]
pub async fn kook_post_json(
    url: String,
    bot_token: String,
    body: String,
    timeout_ms: Option<u64>,
) -> Result<KookHttpResponse, String> {
    if !is_allowed_kook_post_url(&url) {
        return Err("disallowed_kook_url".to_string());
    }
    let token = bot_token.trim();
    if token.is_empty() {
        return Err("empty_bot_token".to_string());
    }

    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_millis(timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS)))
        .build()
        .map_err(|_| "http_client_init_failed".to_string())?;

    let response = client
        .post(&url)
        .header("Authorization", format!("Bot {token}"))
        .header("Content-Type", "application/json")
        .body(body)
        .send()
        .await
        .map_err(|_| "network_or_timeout".to_string())?;

    let status = response.status().as_u16();
    let ok = response.status().is_success();
    let retry_after = response
        .headers()
        .get("retry-after")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let rate_limit_reset = response
        .headers()
        .get("x-rate-limit-reset")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    let parsed = response
        .json::<Value>()
        .await
        .unwrap_or(Value::Null);

    Ok(KookHttpResponse {
        ok,
        status,
        retry_after,
        rate_limit_reset,
        json: parsed,
    })
}

/// 过滤 KOOK 官方网关推送的 s:0 按钮点击事件（d.extra.type == "message_btn_click"）。
pub fn extract_button_click_event(payload: &Value) -> Option<Value> {
    if payload.get("s")?.as_i64()? != 0 {
        return None;
    }
    let event_type = payload
        .get("d")?
        .get("extra")?
        .get("type")?
        .as_str()?;
    if event_type != "message_btn_click" {
        return None;
    }
    Some(payload.clone())
}

async fn fetch_gateway_url(bot_token: &str) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|_| "gateway_client_failed".to_string())?;

    let resp = client
        .get(KOOK_GATEWAY_URL)
        .header("Authorization", format!("Bot {bot_token}"))
        .send()
        .await
        .map_err(|_| "gateway_network_error".to_string())?;

    if !resp.status().is_success() {
        return Err(format!("gateway_http_{}", resp.status().as_u16()));
    }
    let body = resp
        .json::<Value>()
        .await
        .map_err(|_| "gateway_invalid_json".to_string())?;
    if body.get("code").and_then(|v| v.as_i64()) != Some(0) {
        return Err("gateway_api_error".to_string());
    }
    body.get("data")
        .and_then(|d| d.get("url"))
        .and_then(|u| u.as_str())
        .filter(|u| u.starts_with("wss://"))
        .map(|u| u.to_string())
        .ok_or_else(|| "gateway_url_missing".to_string())
}

/// 启动 KOOK 官方 WebSocket 网关监听，将 message_btn_click 实时转发给前端驱动 T05B / T05C。
#[tauri::command]
pub async fn kook_ws_start(
    app: AppHandle,
    state: State<'_, KookWsState>,
    bot_token: String,
) -> Result<KookWsStatusEvent, String> {
    let token = bot_token.trim().to_string();
    if token.is_empty() {
        return Err("empty_bot_token".to_string());
    }

    let mut guard = state.task.lock().await;
    if let Some(existing) = guard.take() {
        existing.abort();
    }

    let gateway_url = match fetch_gateway_url(&token).await {
        Ok(url) => url,
        Err(reason) => {
            let status = KookWsStatusEvent {
                connected: false,
                reason: Some(reason.clone()),
            };
            let _ = app.emit("kook-ws-status", &status);
            return Ok(status);
        }
    };

    let (ws_stream, _) = match tokio_tungstenite::connect_async(&gateway_url).await {
        Ok(pair) => pair,
        Err(_) => {
            let status = KookWsStatusEvent {
                connected: false,
                reason: Some("ws_connect_failed".to_string()),
            };
            let _ = app.emit("kook-ws-status", &status);
            return Ok(status);
        }
    };

    let connected_status = KookWsStatusEvent {
        connected: true,
        reason: None,
    };
    let _ = app.emit("kook-ws-status", &connected_status);

    let app_clone = app.clone();
    let handle = tokio::spawn(async move {
        let (mut write, mut read) = ws_stream.split();
        let last_sn = Arc::new(AtomicI64::new(0));
        let mut heartbeat = tokio::time::interval(Duration::from_secs(30));
        // 首次 tick 立即触发，跳过一次避免刚连上就发 ping
        heartbeat.tick().await;

        let disconnect_reason = loop {
            tokio::select! {
                _ = heartbeat.tick() => {
                    let ping = json!({ "s": 2, "sn": last_sn.load(Ordering::Relaxed) });
                    if write.send(Message::Text(ping.to_string())).await.is_err() {
                        break "heartbeat_send_failed".to_string();
                    }
                }
                msg = read.next() => {
                    match msg {
                        Some(Ok(Message::Text(text))) => {
                            if let Ok(parsed) = serde_json::from_str::<Value>(&text) {
                                if let Some(sn) = parsed.get("sn").and_then(|v| v.as_i64()) {
                                    last_sn.store(sn, Ordering::Relaxed);
                                }
                                let signal = parsed.get("s").and_then(|v| v.as_i64()).unwrap_or(-1);
                                if signal == 5 {
                                    break "server_reconnect_requested".to_string();
                                }
                                if let Some(btn_event) = extract_button_click_event(&parsed) {
                                    let _ = app_clone.emit("kook-button-click", btn_event);
                                }
                            }
                        }
                        Some(Ok(Message::Ping(data))) => {
                            if write.send(Message::Pong(data)).await.is_err() {
                                break "pong_failed".to_string();
                            }
                        }
                        Some(Ok(Message::Close(_))) => break "ws_closed".to_string(),
                        Some(Err(_)) => break "ws_read_error".to_string(),
                        None => break "ws_eof".to_string(),
                        _ => {}
                    }
                }
            }
        };

        let _ = app_clone.emit(
            "kook-ws-status",
            KookWsStatusEvent {
                connected: false,
                reason: Some(disconnect_reason),
            },
        );
    });

    *guard = Some(handle);
    Ok(connected_status)
}

#[tauri::command]
pub async fn kook_ws_stop(
    app: AppHandle,
    state: State<'_, KookWsState>,
) -> Result<(), String> {
    let mut guard = state.task.lock().await;
    if let Some(existing) = guard.take() {
        existing.abort();
    }
    let _ = app.emit(
        "kook-ws-status",
        KookWsStatusEvent {
            connected: false,
            reason: Some("stopped_by_user".to_string()),
        },
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kook_url_whitelist_allows_only_official_create_and_update() {
        assert!(is_allowed_kook_post_url(KOOK_MESSAGE_CREATE_URL));
        assert!(is_allowed_kook_post_url(KOOK_MESSAGE_UPDATE_URL));
        assert!(!is_allowed_kook_post_url("https://evil.example/api"));
        assert!(!is_allowed_kook_post_url("https://www.kookapp.cn/api/v3/message/delete"));
    }

    #[test]
    fn extracts_only_official_button_click_events() {
        let valid = json!({
            "s": 0,
            "sn": 42,
            "d": {
                "extra": {
                    "type": "message_btn_click",
                    "body": {
                        "msg_id": "m1",
                        "user_id": "1001",
                        "value": "t05b|r1|777|approve",
                        "target_id": "777"
                    }
                }
            }
        });
        assert!(extract_button_click_event(&valid).is_some());

        let hello = json!({ "s": 1, "d": { "code": 0 } });
        assert!(extract_button_click_event(&hello).is_none());

        let other_event = json!({ "s": 0, "d": { "extra": { "type": "added_reaction" } } });
        assert!(extract_button_click_event(&other_event).is_none());
    }
}
