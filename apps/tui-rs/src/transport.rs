//! Platform transport for the newline-delimited JSON-RPC daemon connection.
//!
//! - On Unix the endpoint is a filesystem socket path and [`Stream`] is
//!   [`std::os::unix::net::UnixStream`].
//! - On Windows x64 the endpoint is a named-pipe path
//!   (`\\.\pipe\unagent-daemon-<16 hex>`) passed through `--socket`; [`Stream`]
//!   is [`NamedPipeStream`], an overlapped `Read`/`Write` wrapper around a Win32
//!   pipe handle. Only `x86_64-pc-windows-msvc` is supported.
//!
//! # Why overlapped I/O on Windows
//!
//! The client keeps one duplicated handle for the blocking reader thread and
//! the original handle for the main thread's writer. Handles opened without
//! `FILE_FLAG_OVERLAPPED` serialize synchronous I/O on the same kernel file
//! object: a pending blocking `ReadFile` on the duplicate blocks the
//! concurrent `WriteFile` on the other handle, which deadlocks startup before
//! the first frame is drawn. Opening with `FILE_FLAG_OVERLAPPED` and completing
//! each operation through an event + `GetOverlappedResult` lets the two
//! directions make progress concurrently.

use std::io::BufReader;

#[cfg(unix)]
pub use std::os::unix::net::UnixStream as Stream;

/// Connects to the daemon endpoint and returns a buffered reader over a cloned
/// stream together with the writable stream. The reader and writer own
/// independent descriptors/handles so the reader thread and
/// [`crate::model::App`] can use them concurrently.
#[cfg(unix)]
pub fn connect_endpoint(path: &str) -> std::io::Result<(BufReader<Stream>, Stream)> {
    let stream = Stream::connect(path)?;
    let reader_stream = stream.try_clone()?;
    Ok((BufReader::new(reader_stream), stream))
}

#[cfg(windows)]
use std::ffi::OsStr;
#[cfg(windows)]
use std::io::{self, Read, Write};
#[cfg(windows)]
use std::os::windows::ffi::OsStrExt;

#[cfg(windows)]
use windows_sys::Win32::Foundation::{
    CloseHandle, DuplicateHandle, DUPLICATE_SAME_ACCESS, ERROR_BROKEN_PIPE, ERROR_IO_PENDING,
    ERROR_PIPE_NOT_CONNECTED, HANDLE, INVALID_HANDLE_VALUE,
};
#[cfg(windows)]
use windows_sys::Win32::Storage::FileSystem::{CreateFileW, ReadFile, WriteFile};
#[cfg(windows)]
use windows_sys::Win32::System::Threading::{CreateEventW, GetCurrentProcess};
#[cfg(windows)]
use windows_sys::Win32::System::IO::{GetOverlappedResult, OVERLAPPED};

/// Win32 error `ERROR_PIPE_CONNECTED`: a client already connected to an
/// instance that was created in listening state. Only the in-process test
/// pair observes it.
#[cfg(test)]
#[cfg(windows)]
const ERROR_PIPE_CONNECTED: i32 = 535;

/// A blocking, unbuffered client handle to a Windows named pipe.
///
/// The handle is opened with `FILE_FLAG_OVERLAPPED`; each [`Read`]/[`Write`]
/// issues one overlapped operation and waits on its own event, so the call
/// still blocks the calling thread until completion while remaining safe to
/// use concurrently with a blocking operation on a [`try_clone`]ed handle.
///
/// The handle is closed on [`Drop`]. [`NamedPipeStream::try_clone`] duplicates
/// the underlying handle with `DuplicateHandle` so the buffered reader and the
/// writer own independent handles to the same pipe instance.
#[cfg(windows)]
pub struct NamedPipeStream {
    handle: HANDLE,
}

// SAFETY: a Win32 pipe handle is a process-wide kernel object and may be used
// from any thread. Each `NamedPipeStream` owns a distinct handle: `connect`
// opens one and `try_clone` duplicates it with `DuplicateHandle`, so the
// buffered reader and the writer never share a handle. Every instance is used
// by a single thread (the reader loop or the main writer), never concurrently.
#[cfg(windows)]
unsafe impl Send for NamedPipeStream {}

#[cfg(windows)]
impl NamedPipeStream {
    /// Opens an existing named-pipe path (for example
    /// `\\.\pipe\unagent-daemon-<hex>`) for read/write access.
    pub fn connect(path: &str) -> io::Result<Self> {
        let mut wide: Vec<u16> = OsStr::new(path).encode_wide().collect();
        wide.push(0);

        // GENERIC_READ (0x8000_0000) | GENERIC_WRITE (0x4000_0000).
        let desired_access = 0x8000_0000u32 | 0x4000_0000u32;
        // FILE_FLAG_OVERLAPPED (0x4000_0000): required for concurrent reads on
        // a duplicated handle and writes on this one (see module docs).
        let flags = 0x4000_0000u32;

        // SAFETY: `wide` is a NUL-terminated UTF-16 buffer that outlives the
        // call. The remaining arguments are null (no security attributes, no
        // template handle); `OPEN_EXISTING` (3) opens the daemon-created pipe
        // instance.
        let handle = unsafe {
            CreateFileW(
                wide.as_ptr(),
                desired_access,
                0,
                std::ptr::null(),
                3,
                flags,
                std::ptr::null_mut(),
            )
        };

        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        Ok(Self { handle })
    }

    /// Wraps an existing owned pipe handle (used by in-process tests).
    #[cfg(test)]
    pub(crate) fn from_handle(handle: HANDLE) -> Self {
        Self { handle }
    }

    /// Duplicates the owned pipe handle so reader and writer can each own a
    /// handle to the same pipe instance.
    pub fn try_clone(&self) -> io::Result<Self> {
        let mut duplicate: HANDLE = std::ptr::null_mut();

        // SAFETY: `self.handle` is a valid handle owned by this value in the
        // current process and `duplicate` is a valid out-pointer.
        let ok = unsafe {
            DuplicateHandle(
                GetCurrentProcess(),
                self.handle,
                GetCurrentProcess(),
                &mut duplicate,
                0,
                0,
                DUPLICATE_SAME_ACCESS,
            )
        };

        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Self { handle: duplicate })
    }

    /// Runs one overlapped `ReadFile`/`WriteFile` and blocks until it finishes,
    /// returning the number of bytes transferred.
    ///
    /// `issue` performs the Win32 call with a pointer to the stack-local
    /// [`OVERLAPPED`]. It returns `(ok, immediate_bytes)`. A `FALSE` result with
    /// `ERROR_IO_PENDING` is completed through `GetOverlappedResult`; any other
    /// error is mapped by the caller.
    fn run_overlapped<F>(&self, mut issue: F) -> io::Result<usize>
    where
        F: FnMut(HANDLE, *mut OVERLAPPED) -> (i32, u32),
    {
        // Manual-reset event; the kernel signals it when the operation completes.
        let event = unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) };
        if event.is_null() {
            return Err(io::Error::last_os_error());
        }

        let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
        overlapped.hEvent = event;

        let (ok, transferred) = issue(self.handle, &mut overlapped);

        let result = if ok != 0 {
            // Completed synchronously.
            Ok(transferred as usize)
        } else {
            let error = io::Error::last_os_error();
            if error.raw_os_error() == Some(ERROR_IO_PENDING as i32) {
                let mut completed = 0u32;
                // SAFETY: `overlapped` and `completed` are valid and the
                // operation owns the OVERLAPPED until completion. `bWait = 1`
                // blocks until the overlapped operation finishes.
                let waited =
                    unsafe { GetOverlappedResult(self.handle, &overlapped, &mut completed, 1) };
                if waited == 0 {
                    Err(io::Error::last_os_error())
                } else {
                    Ok(completed as usize)
                }
            } else {
                Err(error)
            }
        };

        // SAFETY: the event handle is valid and no longer in use.
        unsafe {
            let _ = CloseHandle(event);
        }
        result
    }
}

#[cfg(windows)]
impl Read for NamedPipeStream {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }

        let result = self.run_overlapped(|handle, overlapped| {
            let mut bytes_read = 0u32;
            // SAFETY: `buf` is a valid writable slice for `buf.len()` bytes and
            // `bytes_read`/`overlapped` are valid out-pointers.
            let ok = unsafe {
                ReadFile(
                    handle,
                    buf.as_mut_ptr(),
                    buf.len() as u32,
                    &mut bytes_read,
                    overlapped,
                )
            };
            (ok, bytes_read)
        });

        match result {
            Ok(n) => Ok(n),
            Err(error) => match error.raw_os_error() {
                // Mirror UnixStream EOF semantics for the reader loop.
                Some(code)
                    if code == ERROR_BROKEN_PIPE as i32
                        || code == ERROR_PIPE_NOT_CONNECTED as i32 =>
                {
                    Ok(0)
                }
                _ => Err(error),
            },
        }
    }
}

#[cfg(windows)]
impl Write for NamedPipeStream {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }

        self.run_overlapped(|handle, overlapped| {
            let mut bytes_written = 0u32;
            // SAFETY: `buf` is a valid readable slice for `buf.len()` bytes and
            // `bytes_written`/`overlapped` are valid out-pointers.
            let ok = unsafe {
                WriteFile(
                    handle,
                    buf.as_ptr(),
                    buf.len() as u32,
                    &mut bytes_written,
                    overlapped,
                )
            };
            (ok, bytes_written)
        })
    }

    fn flush(&mut self) -> io::Result<()> {
        // The handle is opened without userspace buffering; writes reach the
        // kernel pipe directly, so there is nothing to flush.
        Ok(())
    }
}

#[cfg(windows)]
impl Drop for NamedPipeStream {
    fn drop(&mut self) {
        // SAFETY: the handle is owned by this value and remains valid until
        // `Drop` runs.
        unsafe {
            let _ = CloseHandle(self.handle);
        }
    }
}

/// The platform stream type used by the RPC and model layers.
#[cfg(windows)]
pub type Stream = NamedPipeStream;

/// Connects to the Windows named-pipe endpoint and returns a buffered reader
/// over a duplicated handle plus the writable stream.
#[cfg(windows)]
pub fn connect_endpoint(path: &str) -> std::io::Result<(BufReader<Stream>, Stream)> {
    let stream = NamedPipeStream::connect(path)?;
    let reader_stream = stream.try_clone()?;
    Ok((BufReader::new(reader_stream), stream))
}

/// Creates a connected in-process stream pair for tests.
///
/// On Unix this is `UnixStream::pair`; on Windows it builds a single named pipe
/// instance (server + overlapped client). The returned handles are full
/// [`Stream`] values so the large model/ui test suites run on Windows too.
#[cfg(test)]
pub fn test_pair() -> std::io::Result<(Stream, Stream)> {
    #[cfg(unix)]
    {
        let (a, b) = std::os::unix::net::UnixStream::pair()?;
        // The Unix Stream alias is UnixStream; both ends are already the alias.
        Ok((a, b))
    }
    #[cfg(windows)]
    {
        use std::sync::atomic::{AtomicU64, Ordering};
        use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_OVERLAPPED, PIPE_ACCESS_DUPLEX};
        use windows_sys::Win32::System::Pipes::{
            CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES,
            PIPE_WAIT,
        };

        static NEXT: AtomicU64 = AtomicU64::new(0);
        let unique = NEXT.fetch_add(1, Ordering::Relaxed);
        let name = format!(
            r"\\.\pipe\unagent-test-pair-{}-{}-{}",
            std::process::id(),
            unique,
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        );
        let mut wide: Vec<u16> = OsStr::new(&name).encode_wide().collect();
        wide.push(0);

        // SAFETY: all arguments are valid; the name buffer outlives the call.
        // FILE_FLAG_OVERLAPPED makes the server handle compatible with the
        // overlapped Read/Write implementation used by NamedPipeStream.
        let server = unsafe {
            CreateNamedPipeW(
                wide.as_ptr(),
                PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
                PIPE_UNLIMITED_INSTANCES,
                65_536,
                65_536,
                0,
                std::ptr::null(),
            )
        };
        if server == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }

        let client = NamedPipeStream::connect(&name)?;

        // The client connected during CreateFile; ConnectNamedPipe then fails
        // with ERROR_PIPE_CONNECTED, which is the expected "already connected"
        // state. Anything else is a real failure.
        let connected = unsafe {
            windows_sys::Win32::System::Pipes::ConnectNamedPipe(server, std::ptr::null_mut())
        };
        if connected == 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(ERROR_PIPE_CONNECTED) {
                unsafe {
                    let _ = CloseHandle(server);
                }
                return Err(error);
            }
        }

        Ok((NamedPipeStream::from_handle(server), client))
    }
}

#[cfg(all(test, windows))]
mod windows_concurrency_tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::thread;
    use std::time::Duration;

    /// Reproduces the production topology that deadlocked pre-fix: a blocking
    /// reader on a duplicated handle while the main thread writes on the
    /// original handle. A plain synchronous handle deadlocked here; overlapped
    /// handles must complete the exchange promptly.
    #[test]
    fn concurrent_read_and_write_on_duplicated_handles() {
        let (server, client) = test_pair().expect("pipe pair");
        let mut writer = client;
        let reader_handle = writer.try_clone().expect("duplicate reader");

        // Reader waits for the reply on the duplicated handle, mirroring
        // spawn_reader in main.rs.
        let reader = thread::spawn(move || {
            let mut reader = BufReader::new(reader_handle);
            let mut line = String::new();
            reader.read_line(&mut line).expect("read reply");
            line
        });

        // Give the reader thread time to park in its overlapped ReadFile.
        thread::sleep(Duration::from_millis(200));

        // This WriteFile blocked forever with non-overlapped handles.
        writer
            .write_all(b"{\"jsonrpc\":\"2.0\",\"id\":100,\"method\":\"command.list\"}\n")
            .expect("concurrent write must not block");
        writer.flush().expect("flush");

        let mut server_reader = BufReader::new(server);
        let mut request = String::new();
        server_reader
            .read_line(&mut request)
            .expect("server read request");
        assert!(request.contains("command.list"));
        server_reader
            .get_mut()
            .write_all(b"{\"jsonrpc\":\"2.0\",\"id\":100,\"result\":{}}\n")
            .expect("server reply");
        server_reader.get_mut().flush().ok();

        let reply = reader.join().expect("reader thread");
        assert!(reply.contains("\"id\":100"));
    }

    #[test]
    fn sequential_request_reply_on_one_handle() {
        let (mut server, mut client) = test_pair().expect("pipe pair");
        client
            .write_all(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\"}\n")
            .unwrap();
        client.flush().unwrap();

        let mut request = String::new();
        BufReader::new(&mut server).read_line(&mut request).unwrap();
        assert!(request.contains("ping"));

        server
            .write_all(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":true}\n")
            .unwrap();
        server.flush().unwrap();

        let mut reply = String::new();
        BufReader::new(&mut client).read_line(&mut reply).unwrap();
        assert!(reply.contains("\"result\":true"));
    }
}
