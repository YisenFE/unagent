use std::error::Error;
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;

use serde_json::{json, Value};

pub type RpcResult<T> = Result<T, Box<dyn Error>>;

/// Performs one newline-delimited JSON-RPC request and waits for its response.
/// Startup is sequential; after attach the notification reader owns the BufReader.
pub fn request(
    reader: &mut BufReader<UnixStream>,
    writer: &mut UnixStream,
    id: u64,
    method: &str,
    params: Value,
) -> RpcResult<Value> {
    writer.write_all(
        format!(
            "{}\n",
            json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params})
        )
        .as_bytes(),
    )?;
    writer.flush()?;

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
            continue;
        }
        if let Some(error) = message.get("error") {
            return Err(format!("RPC {method} failed: {error}").into());
        }
        return Ok(message.get("result").cloned().unwrap_or(Value::Null));
    }
}

pub fn connect(socket_path: &str) -> RpcResult<(BufReader<UnixStream>, UnixStream)> {
    let stream = UnixStream::connect(socket_path)?;
    let reader_stream = stream.try_clone()?;
    Ok((BufReader::new(reader_stream), stream))
}

pub fn initialize(reader: &mut BufReader<UnixStream>, writer: &mut UnixStream) -> RpcResult<()> {
    request(
        reader,
        writer,
        1,
        "initialize",
        json!({"protocolVersion": 1, "client": {"name": "unagent-ratatui"}, "capabilities": []}),
    )?;
    Ok(())
}

pub fn attach(
    reader: &mut BufReader<UnixStream>,
    writer: &mut UnixStream,
    cwd: &str,
    session_id: Option<&str>,
) -> RpcResult<Value> {
    match session_id {
        Some(id) => request(
            reader,
            writer,
            2,
            "session.resume",
            json!({"sessionId": id, "afterSeq": 0}),
        ),
        None => request(reader, writer, 2, "session.create", json!({"cwd": cwd})),
    }
}
