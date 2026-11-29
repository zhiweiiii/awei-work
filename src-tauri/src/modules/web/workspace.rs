use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender, TryRecvError};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::Emitter;

use super::{send_text, WsConn};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Snapshot {
    active_group_id: Option<String>,
    active_project_id: Option<u32>,
    groups: Vec<Group>,
    projects: Vec<Project>,
    resident_ids: Vec<u32>,
    providers: Vec<Provider>,
    global_routes: BTreeMap<Agent, Option<String>>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Group {
    id: String,
    name: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Project {
    id: u32,
    group_id: String,
    name: String,
    leaf_ids: Vec<u32>,
    active_leaf_id: u32,
    routes: BTreeMap<Agent, Option<String>>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Provider {
    id: String,
    name: String,
    agent: Agent,
    model: String,
}

#[derive(Deserialize, Serialize, Eq, Ord, PartialEq, PartialOrd)]
#[serde(rename_all = "lowercase")]
enum Agent {
    Claude,
    Codex,
    Agy,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct UsageCard {
    letter: String,
    agent: String,
    short: QuotaWindow,
    week: QuotaWindow,
    failed: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct QuotaWindow {
    percent: Option<u32>,
    reset: Option<String>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct State {
    workspace: Option<Snapshot>,
    usage: Vec<UsageCard>,
    usage_busy: bool,
}

static STATE: Mutex<State> = Mutex::new(State {
    workspace: None,
    usage: Vec::new(),
    usage_busy: false,
});
static REVISION: AtomicU64 = AtomicU64::new(1);

#[tauri::command]
pub fn web_sync_workspace(snapshot: Snapshot) {
    STATE.lock().unwrap().workspace = Some(snapshot);
    REVISION.fetch_add(1, Ordering::Release);
}

#[tauri::command]
pub fn web_sync_usage(usage: Vec<UsageCard>, busy: bool) {
    let mut state = STATE.lock().unwrap();
    state.usage = usage;
    state.usage_busy = busy;
    REVISION.fetch_add(1, Ordering::Release);
}

pub(super) fn push(conn: &mut WsConn, last: &mut u64) -> Result<(), ()> {
    let rev = REVISION.load(Ordering::Acquire);
    if *last != rev {
        let body = json!({ "type": "workspace", "data": &*STATE.lock().unwrap() });
        send_text(conn, &body.to_string())?;
        *last = rev;
    }
    Ok(())
}

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Action {
    CreateGroup {
        name: String,
    },
    RenameGroup {
        group_id: String,
        name: String,
    },
    MoveProject {
        project_id: u32,
        group_id: String,
    },
    GatewayRoute {
        project_id: Option<u32>,
        agent: Agent,
        route: Route,
    },
    RefreshUsage,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Route {
    Inherit,
    Direct,
    Provider { id: String },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    id: String,
    action: Action,
}

impl Request {
    pub(super) fn id(&self) -> &str {
        &self.id
    }

    fn valid(&self) -> bool {
        let group_id = |id: &str| !id.is_empty() && id.len() <= 256;
        let name = |name: &str| {
            !name.trim().is_empty()
                && name.chars().count() <= 60
                && !name.chars().any(char::is_control)
        };
        !self.id.is_empty()
            && self.id.len() <= 64
            && self
                .id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
            && match &self.action {
                Action::CreateGroup { name: value } => name(value),
                Action::RenameGroup {
                    group_id: id,
                    name: value,
                } => group_id(id) && name(value),
                Action::MoveProject {
                    project_id,
                    group_id: id,
                } => *project_id > 0 && group_id(id),
                Action::GatewayRoute {
                    project_id, route, ..
                } => {
                    *project_id != Some(0)
                        && match route {
                            Route::Inherit => project_id.is_some(),
                            Route::Provider { id } => group_id(id),
                            Route::Direct => true,
                        }
                }
                Action::RefreshUsage => true,
            }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Reply {
    accepted: bool,
    message: Option<String>,
}

type Waiters = Mutex<HashMap<u64, SyncSender<Reply>>>;
fn waiters() -> &'static Waiters {
    static WAITERS: OnceLock<Waiters> = OnceLock::new();
    WAITERS.get_or_init(Waiters::default)
}

#[tauri::command]
pub fn web_workspace_reply(request_id: u64, mut reply: Reply) {
    if let Some(tx) = waiters().lock().unwrap().remove(&request_id) {
        reply.message = reply
            .message
            .map(|message| message.chars().take(240).collect());
        let _ = tx.try_send(reply);
    }
}

pub(super) struct Pending {
    id: String,
    ticket: u64,
    since: Instant,
    rx: Receiver<Reply>,
}

impl Pending {
    pub(super) fn start(app: &tauri::AppHandle, request: Request) -> Result<Self, &'static str> {
        if !request.valid() {
            return Err("请求参数无效");
        }
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let ticket = NEXT.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::sync_channel(1);
        waiters().lock().unwrap().insert(ticket, tx);
        let pending = Self {
            id: request.id,
            ticket,
            since: Instant::now(),
            rx,
        };
        app.emit_to(
            "main",
            "terax:web-workspace-action",
            json!({
                "requestId": ticket,
                "action": request.action,
            }),
        )
        .map_err(|_| "桌面端暂不可用")?;
        Ok(pending)
    }

    pub(super) fn poll(&self, conn: &mut WsConn) -> Result<bool, ()> {
        match self.rx.try_recv() {
            Ok(reply) => send_reply(conn, &self.id, reply.accepted, reply.message.as_deref()),
            Err(TryRecvError::Empty) if self.since.elapsed() < Duration::from_secs(120) => {
                return Ok(false);
            }
            Err(_) => send_reply(conn, &self.id, false, Some("桌面端未确认，请检查当前状态")),
        }?;
        Ok(true)
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        waiters().lock().unwrap().remove(&self.ticket);
    }
}

pub(super) fn send_reply(
    conn: &mut WsConn,
    id: &str,
    accepted: bool,
    message: Option<&str>,
) -> Result<(), ()> {
    send_text(
        conn,
        &json!({
            "type": "workspaceAck", "requestId": id, "accepted": accepted, "message": message,
        })
        .to_string(),
    )
}
