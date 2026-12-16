//! Platform transport for the newline-delimited JSON-RPC daemon connection.
//!
//! - On Unix the endpoint is a filesystem socket path and [`Stream`] is
//!   [`std::os::unix::net::UnixStream`].
//! - On Windows x64 the endpoint is a named-pipe path
//!   (`\\.\pipe\unagent-daemon-<16 hex>`) passed through `--socket`; [`Stream`]
//!   is [`NamedPipeStream`], a blocking `Read`/`Write` wrapper around a Win32
//!   pipe handle. Only `x86_64-pc-windows-msvc` is supported.

use std::io::BufReader;

#[cfg(unix)]
pub use std::os::unix::net::UnixStream as Stream;

/// Connects to the daemon endpoint and returns a buffered reader over a cloned
/// stream together with the writable stream. The reader and writer own
/// independent descriptors/handles so the reader thread and [`crate::model::App`]
/// can use them concurrently.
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
    CloseHandle, DuplicateHandle, DUPLICATE_SAME_ACCESS, HANDLE, INVALID_HANDLE_VALUE,
};
#[cfg(windows)]
use windows_sys::Win32::Storage::FileSystem::{CreateFileW, ReadFile, WriteFile};
#[cfg(windows)]
use windows_sys::Win32::System::Threading::GetCurrentProcess;

/// Win32 error `ERROR_BROKEN_PIPE`: the pipe peer closed its end.
#[cfg(windows)]
const ERROR_BROKEN_PIPE: i32 = 109;
/// Win32 error `ERROR_PIPE_NOT_CONNECTED`: no pipe instance is connected.
#[cfg(windows)]
const ERROR_PIPE_NOT_CONNECTED: i32 = 233;

/// A blocking, unbuffered client handle to a Windows named pipe.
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
    /// `\\.\pipe\unagent-daemon-<hex>`) for synchronous read/write access.
    pub fn connect(path: &str) -> io::Result<Self> {
        let mut wide: Vec<u16> = OsStr::new(path).encode_wide().collect();
        wide.push(0);

        // GENERIC_READ (0x8000_0000) | GENERIC_WRITE (0x4000_0000).
        let desired_access = 0x8000_0000u32 | 0x4000_0000u32;

        // SAFETY: `wide` is a NUL-terminated UTF-16 buffer that outlives the
        // call. The remaining arguments are null (no security attributes, no
        // overlapped I/O, no template handle); `OPEN_EXISTING` (3) opens the
        // daemon-created pipe instance.
        let handle = unsafe {
            CreateFileW(
                wide.as_ptr(),
                desired_access,
                0,
                std::ptr::null(),
                3,
                0,
                std::ptr::null_mut(),
            )
        };

        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        Ok(Self { handle })
    }

    /// Duplicates the owned pipe handle so reader and writer can each own a
    /// handle to the same pipe.
    pub fn try_clone(&self) -> io::Result<Self> {
        let mut duplicate: HANDLE = std::ptr::null_mut();

        // SAFETY: `self.handle` is a valid handle owned by this value in the
        // current process and `duplicate` is a valid out-pointer.
        // `DUPLICATE_SAME_ACCESS` is passed in `dwOptions` (the seventh
        // argument, value 2); it copies the source access rights and makes
        // `dwDesiredAccess` (0) ignored. `bInheritHandle` is FALSE.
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
}

#[cfg(windows)]
impl Read for NamedPipeStream {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }

        let mut bytes_read = 0u32;
        // SAFETY: `buf` is a valid writable slice for `buf.len()` bytes and
        // `bytes_read` is a valid out-pointer. The handle was opened without
        // `FILE_FLAG_OVERLAPPED`, so `ReadFile` blocks until data arrives or
        // the pipe errors.
        let ok = unsafe {
            ReadFile(
                self.handle,
                buf.as_mut_ptr(),
                buf.len() as u32,
                &mut bytes_read,
                std::ptr::null_mut(),
            )
        };

        if ok == 0 {
            let error = io::Error::last_os_error();
            if matches!(
                error.raw_os_error(),
                Some(ERROR_BROKEN_PIPE | ERROR_PIPE_NOT_CONNECTED)
            ) {
                // Mirror `UnixStream` EOF semantics for the reader loop.
                return Ok(0);
            }
            return Err(error);
        }

        Ok(bytes_read as usize)
    }
}

#[cfg(windows)]
impl Write for NamedPipeStream {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let mut bytes_written = 0u32;
        // SAFETY: `buf` is a valid readable slice for `buf.len()` bytes and
        // `bytes_written` is a valid out-pointer.
        let ok = unsafe {
            WriteFile(
                self.handle,
                buf.as_ptr(),
                buf.len() as u32,
                &mut bytes_written,
                std::ptr::null_mut(),
            )
        };

        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(bytes_written as usize)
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
