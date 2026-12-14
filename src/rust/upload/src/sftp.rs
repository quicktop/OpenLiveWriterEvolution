//! SFTP over libssh2 (Windows CNG crypto). The host key is checked against the pinned
//! SHA-256 fingerprint before any credential leaves the machine.

use crate::{candidate_names, check_host_key, connect, fingerprint, Failure, Job, Op, Response, Step};
use ssh2::{ErrorCode, FileStat, HashType, KeyboardInteractivePrompt, OpenFlags, OpenType, Prompt, Session, Sftp};
use std::{io::Write, path::Path};

const NO_SUCH_FILE: i32 = 2;

pub(crate) fn run(job: &Job<'_>, out: &mut Response) -> Step<()> {
    let tcp = connect(job)?;
    let mut session = Session::new().map_err(|_| Failure::Protocol)?;
    session.set_timeout(job.timeout.as_millis().min(u32::MAX as u128) as u32);
    session.set_tcp_stream(tcp);
    session.handshake().map_err(|_| Failure::Connect)?;

    let presented = session
        .host_key_hash(HashType::Sha256)
        .map(fingerprint)
        .ok_or(Failure::Protocol)?;
    out.host_key = presented.clone();
    check_host_key(&job.req.host_key, &presented)?;

    authenticate(&session, job)?;
    let sftp = session.sftp().map_err(|_| Failure::Protocol)?;
    let root = if job.req.root.is_empty() { "." } else { job.req.root.as_str() };
    match stat(&sftp, root)? {
        Some(st) if st.is_dir() => {}
        _ => return Err(Failure::Path),
    }
    let result = if job.req.op == Op::Put { put(&sftp, root, job, out) } else { Ok(()) };
    drop(sftp);
    let _ = session.disconnect(None, "bye", None);
    result
}

fn authenticate(session: &Session, job: &Job<'_>) -> Step<()> {
    let user = job.req.user.as_str();
    let methods = session.auth_methods(user).unwrap_or("");
    if methods.split(',').any(|m| m == "password") {
        let _ = session.userauth_password(user, job.req.password.expose());
    }
    if !session.authenticated() && methods.split(',').any(|m| m == "keyboard-interactive") {
        struct Answer<'a>(&'a str);
        impl KeyboardInteractivePrompt for Answer<'_> {
            fn prompt<'b>(&mut self, _: &str, _: &str, prompts: &[Prompt<'b>]) -> Vec<String> {
                // Answer only hidden (password) prompts; never echo the password anywhere.
                prompts
                    .iter()
                    .map(|p| if p.echo { String::new() } else { self.0.to_owned() })
                    .collect()
            }
        }
        let _ = session.userauth_keyboard_interactive(user, &mut Answer(job.req.password.expose()));
    }
    if session.authenticated() { Ok(()) } else { Err(Failure::Auth) }
}

fn put(sftp: &Sftp, root: &str, job: &Job<'_>, out: &mut Response) -> Step<()> {
    let mut folder = root.trim_end_matches('/').to_owned();
    if folder.is_empty() {
        folder.push('/');
    }
    for dir in &job.dirs {
        folder = join(&folder, dir);
        match stat(sftp, &folder)? {
            Some(st) if st.is_dir() => {}
            Some(_) => return Err(Failure::Path),
            None => {
                if sftp.mkdir(Path::new(&folder), 0o755).is_err()
                    && !matches!(stat(sftp, &folder)?, Some(st) if st.is_dir())
                {
                    return Err(Failure::Path);
                }
            }
        }
    }

    let len = job.bytes.len() as u64;
    let mut opened = None;
    for (i, name) in candidate_names(job.name).enumerate() {
        let full = join(&folder, &name);
        if i == 0 {
            if let Some(expected) = job.req.replace_size {
                if let Some(st) = stat(sftp, &full)? {
                    if !st.is_dir() && st.size == Some(expected) {
                        let file = sftp
                            .open_mode(Path::new(&full), OpenFlags::WRITE | OpenFlags::TRUNCATE, 0o644, OpenType::File)
                            .map_err(|_| Failure::Path)?;
                        opened = Some((name, full, file, true));
                        break;
                    }
                    continue;
                }
            }
        }
        // O_EXCL: the server refuses if the name is taken, even by a concurrent upload.
        match sftp.open_mode(Path::new(&full), OpenFlags::WRITE | OpenFlags::EXCLUSIVE, 0o644, OpenType::File) {
            Ok(file) => {
                opened = Some((name, full, file, false));
                break;
            }
            Err(_) => match stat(sftp, &full)? {
                Some(_) => continue,
                None => return Err(Failure::Path),
            },
        }
    }
    let (name, full, mut file, replacing) = opened.ok_or(Failure::Exists)?;

    // One write. A failure is reported, never re-sent.
    out.written = true;
    let written = file.write_all(&job.bytes).and_then(|_| file.flush());
    let closed = file.close();
    drop(file);
    if written.is_err() || closed.is_err() {
        if !replacing {
            out.cleaned = sftp.unlink(Path::new(&full)).is_ok();
        }
        return Err(Failure::Write);
    }
    match stat(sftp, &full)? {
        Some(st) if st.size.is_none() || st.size == Some(len) => {}
        _ => return Err(Failure::Verify),
    }
    let mut rel: Vec<&str> = job.dirs.clone();
    rel.push(&name);
    out.path = rel.join("/");
    out.bytes = len;
    out.replaced = replacing;
    Ok(())
}

fn join(folder: &str, name: &str) -> String {
    if folder.ends_with('/') { format!("{folder}{name}") } else { format!("{folder}/{name}") }
}

/// Ok(None) when the path does not exist.
fn stat(sftp: &Sftp, path: &str) -> Step<Option<FileStat>> {
    match sftp.stat(Path::new(path)) {
        Ok(st) => Ok(Some(st)),
        Err(e) if e.code() == ErrorCode::SFTP(NO_SUCH_FILE) => Ok(None),
        Err(e) => match e.code() {
            ErrorCode::SFTP(_) => Err(Failure::Path),
            ErrorCode::Session(_) => Err(Failure::Connect),
        },
    }
}
