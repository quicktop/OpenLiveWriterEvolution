//! FTP and explicit FTPS (AUTH TLS, PROT P), after writer-rust/src/network.rs.

use crate::{candidate_names, connect, socket, Failure, Job, Op, Protocol, Response, Step};
use std::io::{Cursor, Write};
use suppaftp::{
    native_tls::{self, TlsConnector},
    types::FileType,
    FtpError, Mode, NativeTlsConnector, NativeTlsFtpStream, Status,
};

type Ftp = NativeTlsFtpStream;

pub(crate) fn run(job: &Job<'_>, out: &mut Response) -> Step<()> {
    let stream = connect(job)?;
    let ipv6 = stream.peer_addr().map(|a| a.is_ipv6()).unwrap_or(false);
    let timeout = job.timeout;
    let mut f = Ftp::connect_with_stream(stream).map_err(other)?;
    if job.req.protocol == Protocol::Ftps {
        // No fallback: a refused AUTH TLS, an untrusted certificate or a failed PROT P ends
        // the session before USER/PASS is sent.
        let tls = TlsConnector::builder()
            .min_protocol_version(Some(native_tls::Protocol::Tlsv12))
            .build()
            .map_err(|_| Failure::Tls)?;
        let host = crate::host_for_socket(&job.req.host).to_owned();
        f = f
            .into_secure(NativeTlsConnector::from(tls), &host)
            .map_err(|_| Failure::Tls)?;
    }
    // Data connections go to the control connection's peer, never to an address the server
    // names (no FTP bounce to other hosts).
    f.set_passive_nat_workaround(true);
    if ipv6 {
        f.set_mode(Mode::ExtendedPassive);
    }
    f = f.passive_stream_builder(move |a| socket(a, timeout).map_err(FtpError::ConnectionError));

    f.login(job.req.user.as_str(), job.req.password.expose())
        .map_err(|e| match e {
            FtpError::UnexpectedResponse(r)
                if matches!(
                    r.status,
                    Status::NotLoggedIn
                        | Status::InvalidCredentials
                        | Status::LoginNeedAccount
                        | Status::StoringNeedAccount
                ) =>
            {
                Failure::Auth
            }
            e => other(e),
        })?;
    f.transfer_type(FileType::Binary).map_err(other)?;
    if !job.req.root.is_empty() {
        f.cwd(&job.req.root).map_err(path)?;
    }
    if job.req.op == Op::Put {
        put(&mut f, job, out)?;
    }
    let _ = f.quit();
    Ok(())
}

fn put(f: &mut Ftp, job: &Job<'_>, out: &mut Response) -> Step<()> {
    for dir in &job.dirs {
        if f.cwd(dir).is_err() {
            if let Err(e) = f.mkdir(dir) {
                if matches!(e, FtpError::ConnectionError(_)) {
                    return Err(Failure::Connect);
                }
            }
            f.cwd(dir).map_err(path)?;
        }
    }

    let len = job.bytes.len() as u64;
    let mut listing: Option<Vec<String>> = None;
    let mut chosen: Option<(String, bool)> = None;
    for (i, name) in candidate_names(job.name).enumerate() {
        match remote_size(f, &name, &mut listing)? {
            Remote::Missing => {
                chosen = Some((name, false));
                break;
            }
            Remote::Present(Some(size)) if i == 0 && job.req.replace_size == Some(size) => {
                chosen = Some((name, true));
                break;
            }
            Remote::Present(_) => continue,
        }
    }
    let (name, replacing) = chosen.ok_or(Failure::Exists)?;

    // put_with_stream can send STOR before opening the data socket, negotiating
    // TLS or reading the reply. Even an error here may have created a file.
    out.written = true;
    let mut data = f.put_with_stream(&name).map_err(|e| match e {
        FtpError::UnexpectedResponse(_) => Failure::Path,
        e => write_failure(e),
    })?;
    let copied = std::io::copy(&mut Cursor::new(&job.bytes), &mut data)
        .and_then(|n| data.flush().map(|_| n));
    let finished = f.finalize_put_stream(data);
    let complete = matches!((&copied, &finished), (Ok(n), Ok(())) if *n == len);
    if !complete {
        if !replacing {
            // Remove the partial file this call created. A delete, not a second upload.
            out.cleaned = f.rm(&name).is_ok();
        }
        let _ = f.quit();
        return Err(Failure::Write);
    }
    // Servers without SIZE are accepted; a SIZE that disagrees is not.
    match f.size(&name) {
        Ok(n) if n as u64 != len => return Err(Failure::Verify),
        _ => {}
    }
    out.path = relative(job, &name);
    out.bytes = len;
    out.replaced = replacing;
    Ok(())
}

enum Remote {
    Missing,
    /// Exists; size if the server reports it.
    Present(Option<u64>),
}

fn remote_size(f: &mut Ftp, name: &str, listing: &mut Option<Vec<String>>) -> Step<Remote> {
    match f.size(name) {
        Ok(n) => return Ok(Remote::Present(Some(n as u64))),
        // SIZE 550 can also mean access denied. Require a successful directory listing.
        Err(FtpError::UnexpectedResponse(_)) => {}
        Err(e) => return Err(other(e)),
    }
    // SIZE not supported: fall back to a name listing of the current folder. If even that
    // fails, refuse to write blind.
    if listing.is_none() {
        *listing = Some(match f.nlst(None) {
            Ok(v) => v,
            Err(FtpError::UnexpectedResponse(_)) => return Err(Failure::Protocol),
            Err(e) => return Err(other(e)),
        });
    }
    let names = listing.as_ref().unwrap();
    Ok(if contains(names, name) { Remote::Present(None) } else { Remote::Missing })
}

fn contains(names: &[String], name: &str) -> bool {
    names
        .iter()
        .any(|n| n.trim_end().rsplit('/').next() == Some(name))
}

fn relative(job: &Job<'_>, name: &str) -> String {
    let mut parts: Vec<&str> = job.dirs.clone();
    parts.push(name);
    parts.join("/")
}

fn path(e: FtpError) -> Failure {
    match e {
        FtpError::UnexpectedResponse(_) => Failure::Path,
        e => other(e),
    }
}

fn write_failure(e: FtpError) -> Failure {
    match e {
        FtpError::SecureError(_) => Failure::Tls,
        _ => Failure::Write,
    }
}

fn other(e: FtpError) -> Failure {
    match e {
        FtpError::ConnectionError(_) => Failure::Connect,
        FtpError::SecureError(_) => Failure::Tls,
        _ => Failure::Protocol,
    }
}
