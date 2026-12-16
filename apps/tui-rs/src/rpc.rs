use std::error::Error;
use std::io::{BufRead, BufReader, Write};

use serde_json::{json, Value};

use crate::transport::{self, Stream};

// The Unix socket-pair test below names `UnixStream` through `super::*`.
// Production code is platform-agnostic and uses `crate::transport::Stream`.
#[cfg(unix)]
#[allow(unused_imports)]
use std::os::unix::net::UnixStream;

pub type RpcResult<T> = Result<T, Box<dyn Error>>;

/// Performs one newline-delimited JSON-RPC request and waits for its response.
/// Startup is sequential; after attach the notification reader owns the BufReader.
pub fn request(
    reader: &mut BufReader<Stream>,
    writer: &mut Stream,
    id: u64,
    method: &str,
    params: Value,
) -> RpcResult<(Value, Vec<Value>)> {
    writer.write_all(
        format!(
            "{}\n",
            json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params})
        )
        .as_bytes(),
    )?;
    writer.flush()?;

    let mut notifications = Vec::new();
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 {
            return Err("daemon closed during RPC setup".into());
        }
        let message: Value = match serde_json::from_str(line.trim()) {
            Ok(value) => value,
            Err(_) => continue,
        };
        if message.get("id").and_then(Value::as_u64) != Some(id) {
            // The daemon subscribes during attach and may emit before the RPC
            // response arrives. Keep these for ordered post-attach handling.
            if message.get("method").is_some() {
                notifications.push(message);
            }
            continue;
        }
        if let Some(error) = message.get("error") {
            let detail = error
                .get("message")
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| error.to_string());
            return Err(format!("RPC {method} failed: {detail}").into());
        }
        let result = message.get("result").cloned().unwrap_or(Value::Null);
        return Ok((result, notifications));
    }
}

pub fn connect(socket_path: &str) -> RpcResult<(BufReader<Stream>, Stream)> {
    Ok(transport::connect_endpoint(socket_path)?)
}

pub fn initialize(reader: &mut BufReader<Stream>, writer: &mut Stream) -> RpcResult<Value> {
    let (result, _notifications) = request(
        reader,
        writer,
        1,
        "initialize",
        json!({"protocolVersion": 1, "client": {"name": "unagent-ratatui"}, "capabilities": []}),
    )?;
    Ok(result)
}

pub fn attach(
    reader: &mut BufReader<Stream>,
    writer: &mut Stream,
    cwd: &str,
    session_id: Option<&str>,
    after_seq: u64,
) -> RpcResult<(Value, Vec<Value>)> {
    match session_id {
        Some(id) => request(
            reader,
            writer,
            2,
            "session.resume",
            json!({"sessionId": id, "afterSeq": after_seq}),
        ),
        None => request(reader, writer, 2, "session.create", json!({"cwd": cwd})),
    }
}

#[cfg(test)]
mod tests {
    use std::thread;

    use super::*;

    #[test]
    fn attach_resumes_after_seq_and_buffers_notifications_before_response() {
        let (client, mut server) = UnixStream::pair().expect("unix socket pair");
        let server_thread = thread::spawn(move || {
            let mut reader = BufReader::new(server.try_clone().expect("server clone"));
            let mut line = String::new();
            reader.read_line(&mut line).expect("read attach");
            let request: Value = serde_json::from_str(line.trim()).expect("request json");
            assert_eq!(request["method"], "session.resume");
            assert_eq!(request["params"]["sessionId"], "session-1");
            assert_eq!(request["params"]["afterSeq"], 42);

            server
                .write_all(
                    format!(
                        "{}\n",
                        json!({"method": "session.event", "params": {"event": {"seq": 43}}})
                    )
                    .as_bytes(),
                )
                .expect("write notification");
            server
                .write_all(
                    format!(
                        "{}\n",
                        json!({"jsonrpc": "2.0", "id": 2, "result": {"sessionId": "session-1"}})
                    )
                    .as_bytes(),
                )
                .expect("write response");
        });

        let mut reader = BufReader::new(client.try_clone().expect("client clone"));
        let mut writer = client;
        let (attach, pending) =
            attach(&mut reader, &mut writer, "/tmp", Some("session-1"), 42).expect("attach result");

        assert_eq!(attach["sessionId"], "session-1");
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0]["method"], "session.event");
        server_thread.join().expect("server thread");
    }
}
