//! Provider credentials and one OpenAI-compatible completion call.
//! The API key is read here and is never returned to the webview.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::HostError;

const SERVICE: &str = "com.teknic.os";
const ACCOUNT: &str = "ai-provider";
const SESSION_ACCOUNT: &str = "remembered-session";
const MAX_MESSAGES: usize = 40;
const MAX_CONTENT: usize = 32_000;
const MAX_TOOLS: usize = 30;

pub trait SecretStore {
    fn get(&self) -> Result<Option<String>, String>;
    fn set(&self, secret: &str) -> Result<(), String>;
    fn clear(&self) -> Result<(), String>;
}

#[cfg(test)]
pub struct MemoryStore {
    value: std::sync::Mutex<Option<String>>,
}

#[cfg(test)]
impl MemoryStore {
    pub fn new() -> Self {
        Self {
            value: std::sync::Mutex::new(None),
        }
    }
}

#[cfg(test)]
impl SecretStore for MemoryStore {
    fn get(&self) -> Result<Option<String>, String> {
        Ok(self
            .value
            .lock()
            .map_err(|_| "unavailable".to_string())?
            .clone())
    }

    fn set(&self, secret: &str) -> Result<(), String> {
        *self.value.lock().map_err(|_| "unavailable".to_string())? = Some(secret.to_string());
        Ok(())
    }

    fn clear(&self) -> Result<(), String> {
        *self.value.lock().map_err(|_| "unavailable".to_string())? = None;
        Ok(())
    }
}

/// One entry in the OS credential store (Windows Credential Manager, macOS Keychain).
pub struct KeyringStore {
    account: &'static str,
}

impl KeyringStore {
    pub fn ai() -> Self {
        Self { account: ACCOUNT }
    }

    pub fn session() -> Self {
        Self {
            account: SESSION_ACCOUNT,
        }
    }
}

impl SecretStore for KeyringStore {
    fn get(&self) -> Result<Option<String>, String> {
        let entry =
            keyring::Entry::new(SERVICE, self.account).map_err(|_| "unavailable".to_string())?;
        match entry.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err("unavailable".to_string()),
        }
    }

    fn set(&self, secret: &str) -> Result<(), String> {
        let entry =
            keyring::Entry::new(SERVICE, self.account).map_err(|_| "unavailable".to_string())?;
        entry
            .set_password(secret)
            .map_err(|_| "unavailable".to_string())
    }

    fn clear(&self) -> Result<(), String> {
        let entry =
            keyring::Entry::new(SERVICE, self.account).map_err(|_| "unavailable".to_string())?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err("unavailable".to_string()),
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IncomingToolCall {
    pub id: String,
    pub name: String,
    pub arguments: Value,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
    #[serde(default)]
    pub tool_calls: Vec<IncomingToolCall>,
    #[serde(default)]
    pub tool_call_id: String,
    #[serde(default)]
    pub name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolSpec {
    pub name: String,
    pub description: String,
    pub parameters: Value,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletionRequest {
    pub base_url: String,
    pub model: String,
    pub system: String,
    pub messages: Vec<ChatMessage>,
    pub tools: Vec<ToolSpec>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    pub arguments: Value,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Completion {
    pub content: String,
    pub tool_calls: Vec<ToolCall>,
}

pub fn endpoint_allowed(base: &str) -> bool {
    if base.len() > 200 || base.contains([' ', '\n', '\r', '@']) {
        return false;
    }
    if let Some(rest) = base.strip_prefix("https://") {
        return !rest.is_empty();
    }
    for prefix in ["http://127.0.0.1", "http://localhost"] {
        if let Some(rest) = base.strip_prefix(prefix) {
            return rest.is_empty() || rest.starts_with(':') || rest.starts_with('/');
        }
    }
    false
}

pub fn redact(text: &str, secret: &str) -> String {
    let hidden = if secret.len() >= 8 {
        text.replace(secret, "[redacted]")
    } else {
        text.to_string()
    };
    let mut result = String::new();
    let mut rest = hidden.as_str();
    while let Some(start) = rest.find("Bearer ") {
        let token_at = start + "Bearer ".len();
        result.push_str(&rest[..token_at]);
        let after = &rest[token_at..];
        let end = after.find(char::is_whitespace).unwrap_or(after.len());
        result.push_str("[redacted]");
        rest = &after[end..];
    }
    result.push_str(rest);
    result
}

pub fn parse_completion(body: &str) -> Result<Completion, HostError> {
    let value: Value =
        serde_json::from_str(body).map_err(|_| HostError::invalid_argument("malformed"))?;
    let message = value
        .pointer("/choices/0/message")
        .ok_or_else(|| HostError::invalid_argument("malformed"))?;
    let content = message
        .get("content")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let mut tool_calls = Vec::new();
    if let Some(list) = message.get("tool_calls").and_then(Value::as_array) {
        for call in list {
            let name = call
                .pointer("/function/name")
                .and_then(Value::as_str)
                .ok_or_else(|| HostError::invalid_argument("malformed"))?;
            let arguments_text = call
                .pointer("/function/arguments")
                .and_then(Value::as_str)
                .unwrap_or("{}");
            let arguments = serde_json::from_str(arguments_text)
                .map_err(|_| HostError::invalid_argument("malformed"))?;
            let id = call
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            tool_calls.push(ToolCall {
                id,
                name: name.to_string(),
                arguments,
            });
        }
    }
    Ok(Completion {
        content,
        tool_calls,
    })
}

fn completions_url(base: &str) -> String {
    let trimmed = base.trim_end_matches('/');
    if trimmed.ends_with("/chat/completions") {
        trimmed.to_string()
    } else {
        format!("{trimmed}/chat/completions")
    }
}

/// The page sees only a category: never the provider's body, which may echo the key.
pub fn failure_category(status: Option<u16>, message: &str) -> &'static str {
    match status {
        Some(401 | 403) => return "unauthorized",
        Some(404) => return "address",
        Some(429) => return "rate_limited",
        Some(_) => return "unavailable",
        None => {}
    }
    let lower = message.to_lowercase();
    if lower.contains("timed out") || lower.contains("timeout") {
        "timeout"
    } else {
        "unavailable"
    }
}

fn provider_failure(error: &ureq::Error, secret: &str) -> HostError {
    let status = match error {
        ureq::Error::Status(code, _) => Some(*code),
        ureq::Error::Transport(_) => None,
    };
    let public = redact(&error.to_string(), secret);
    let category = failure_category(status, &public);
    if category != "timeout" && category != "unavailable" {
        log::info!("AI provider refused the request: {category}");
        HostError::unavailable(category)
    } else if category == "timeout" {
        HostError::unavailable("timeout")
    } else {
        log::info!("AI provider request failed");
        HostError::unavailable("unavailable")
    }
}

/// Sends one completion. `secret` is attached as a header inside this process only.
pub fn complete(
    store: &dyn SecretStore,
    request: &CompletionRequest,
) -> Result<Completion, HostError> {
    let secret = store
        .get()
        .map_err(|_| HostError::unavailable("store"))?
        .filter(|value| !value.is_empty())
        .ok_or_else(|| HostError::unavailable("not_configured"))?;
    if !endpoint_allowed(&request.base_url)
        || request.model.trim().is_empty()
        || request.model.len() > 80
    {
        return Err(HostError::invalid_argument("address"));
    }
    if request.messages.len() > MAX_MESSAGES || request.tools.len() > MAX_TOOLS {
        return Err(HostError::invalid_argument("too large"));
    }
    if request.system.len() > MAX_CONTENT
        || request
            .messages
            .iter()
            .any(|message| message.content.len() > MAX_CONTENT)
    {
        return Err(HostError::invalid_argument("too large"));
    }
    let payload = request_body(request);
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(30))
        .timeout_read(Duration::from_secs(90))
        .build();
    match agent
        .post(&completions_url(&request.base_url))
        .set("Authorization", &format!("Bearer {secret}"))
        .set("Content-Type", "application/json")
        .send_string(&payload.to_string())
    {
        Ok(response) => {
            let text = response
                .into_string()
                .map_err(|_| HostError::unavailable("unavailable"))?;
            parse_completion(&text)
        }
        Err(error) => Err(provider_failure(&error, &secret)),
    }
}

/// The chat completions body. `tools` is left out when empty: OpenAI and Gemini's
/// OpenAI-compatible endpoint both reject `"tools": []` with HTTP 400, which made the
/// settings "Test connection" (sent with no tools) fail for every provider.
fn request_body(request: &CompletionRequest) -> Value {
    let mut payload = serde_json::json!({
        "model": request.model,
        "messages": message_payload(&request.system, &request.messages),
    });
    if !request.tools.is_empty() {
        payload["tools"] = request
            .tools
            .iter()
            .map(|tool| {
                serde_json::json!({
                    "type": "function",
                    "function": {
                        "name": tool.name,
                        "description": tool.description,
                        "parameters": tool.parameters,
                    }
                })
            })
            .collect::<Vec<_>>()
            .into();
    }
    payload
}

fn message_payload(system: &str, messages: &[ChatMessage]) -> Vec<Value> {
    let mut payload = vec![serde_json::json!({ "role": "system", "content": system })];
    for message in messages {
        if message.role == "assistant" && !message.tool_calls.is_empty() {
            payload.push(serde_json::json!({
                "role": "assistant",
                "content": message.content,
                "tool_calls": message.tool_calls.iter().map(|call| serde_json::json!({
                    "id": call.id,
                    "type": "function",
                    "function": { "name": call.name, "arguments": call.arguments.to_string() }
                })).collect::<Vec<_>>(),
            }));
        } else if message.role == "tool" {
            payload.push(serde_json::json!({
                "role": "tool",
                "tool_call_id": message.tool_call_id,
                "name": message.name,
                "content": message.content,
            }));
        } else {
            payload.push(serde_json::json!({ "role": message.role, "content": message.content }));
        }
    }
    payload
}

pub fn accept_secret(secret: &str) -> Result<&str, HostError> {
    let trimmed = secret.trim();
    if trimmed.is_empty() || trimmed.len() > 512 || trimmed.contains(['\n', '\r']) {
        return Err(HostError::invalid_argument("key"));
    }
    Ok(trimmed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_https_and_local_addresses_only() {
        assert!(endpoint_allowed("https://api.example.com/v1"));
        assert!(endpoint_allowed("http://127.0.0.1:8080/v1"));
        assert!(endpoint_allowed("http://localhost:11434"));
        assert!(!endpoint_allowed("http://example.com"));
        assert!(!endpoint_allowed("https://user:secret@example.com"));
        assert!(!endpoint_allowed("file:///tmp/x"));
    }

    #[test]
    fn redacts_the_secret_and_bearer_tokens() {
        let secret = "test-secret-value";
        let text = format!("failed Authorization: Bearer {secret} more");
        let redacted = redact(&text, secret);
        assert!(!redacted.contains(secret));
        assert!(redacted.contains("[redacted]"));
    }

    #[test]
    fn parses_a_tool_call_and_rejects_a_broken_body() {
        let body = r#"{"choices":[{"message":{"content":"Done","tool_calls":[{"id":"1","function":{"name":"preview_document","arguments":"{\"documentId\":\"abc\"}"}}]}}]}"#;
        let parsed = parse_completion(body).expect("completion");
        assert_eq!(parsed.content, "Done");
        assert_eq!(parsed.tool_calls[0].name, "preview_document");
        assert_eq!(parsed.tool_calls[0].arguments["documentId"], "abc");
        assert!(parse_completion("not-json").is_err());
        assert!(parse_completion(r#"{"choices":[{"message":{"tool_calls":[{"function":{"name":"x","arguments":"{"}}]}}]}"#).is_err());
    }

    #[test]
    fn a_missing_key_does_not_call_the_network() {
        let store = MemoryStore::new();
        let request = CompletionRequest {
            base_url: "https://api.example.com/v1".into(),
            model: "example".into(),
            system: "test".into(),
            messages: Vec::new(),
            tools: Vec::new(),
        };
        let error = complete(&store, &request).expect_err("missing key");
        assert_eq!(error, HostError::unavailable("not_configured"));
    }

    #[test]
    fn an_empty_tool_list_is_left_out_of_the_request_body() {
        let mut request = CompletionRequest {
            base_url: "https://generativelanguage.googleapis.com/v1beta/openai".into(),
            model: "gemini-2.5-flash".into(),
            system: "Reply with OK.".into(),
            messages: Vec::new(),
            tools: Vec::new(),
        };
        let body = request_body(&request);
        assert!(body.get("tools").is_none());
        assert_eq!(body["messages"][0]["role"], "system");
        request.tools.push(ToolSpec {
            name: "search".into(),
            description: "Find".into(),
            parameters: serde_json::json!({ "type": "object" }),
        });
        let body = request_body(&request);
        assert_eq!(body["tools"][0]["function"]["name"], "search");
        assert_eq!(
            completions_url(&request.base_url),
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
        );
    }

    #[test]
    fn provider_failures_become_safe_categories() {
        assert_eq!(failure_category(Some(401), ""), "unauthorized");
        assert_eq!(failure_category(Some(403), ""), "unauthorized");
        assert_eq!(failure_category(Some(404), ""), "address");
        assert_eq!(failure_category(Some(429), ""), "rate_limited");
        assert_eq!(failure_category(Some(500), ""), "unavailable");
        assert_eq!(failure_category(None, "connection timed out"), "timeout");
        assert_eq!(failure_category(None, "dns failed"), "unavailable");
    }

    #[test]
    fn an_unreachable_provider_is_reported_as_unavailable_not_as_missing() {
        let store = MemoryStore::new();
        store.set("local-test-value").expect("set");
        let request = CompletionRequest {
            base_url: "http://127.0.0.1:9/v1".into(),
            model: "example".into(),
            system: "test".into(),
            messages: Vec::new(),
            tools: Vec::new(),
        };
        let error = complete(&store, &request).expect_err("nothing listens on port 9");
        assert!(
            error == HostError::unavailable("unavailable")
                || error == HostError::unavailable("timeout"),
            "{error:?}"
        );
    }

    #[test]
    fn memory_store_round_trips_without_the_os_keychain() {
        let store = MemoryStore::new();
        assert_eq!(store.get().expect("get"), None);
        store.set("local-test-value").expect("set");
        assert_eq!(
            store.get().expect("get").as_deref(),
            Some("local-test-value")
        );
        store.clear().expect("clear");
        assert_eq!(store.get().expect("get"), None);
        assert!(accept_secret("").is_err());
        assert!(accept_secret("ok").is_ok());
    }
}
