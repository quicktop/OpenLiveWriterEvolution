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
    let (name, full, mut file, replacing) = open_target(
        &folder, job.name, job.req.replace_size, out,
        |path| stat(sftp, path),
        |path, mode| sftp.open_mode(Path::new(path), OpenFlags::WRITE | mode, 0o644, OpenType::File)
            .map_err(|_| Failure::Path),
    )?;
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

fn open_target<T>(
    folder: &str, file_name: &str, replace_size: Option<u64>, out: &mut Response,
    mut lookup: impl FnMut(&str) -> Step<Option<FileStat>>,
    mut open: impl FnMut(&str, OpenFlags) -> Step<T>,
) -> Step<(String, String, T, bool)> {
    for (i, name) in candidate_names(file_name).enumerate() {
        let full = join(folder, &name);
        let replacing = match lookup(&full)? {
            None => false,
            Some(st) if i == 0 && replace_size.is_some() && st.is_file() && st.size == replace_size => true,
            Some(_) => continue,
        };
        // An OPEN can create or truncate even if its reply is lost. Only a
        // collision observed *before* OPEN permits trying a different name.
        let mode = if replacing { OpenFlags::TRUNCATE } else { OpenFlags::EXCLUSIVE };
        out.written = true;
        let file = open(&full, mode)?;
        return Ok((name, full, file, replacing));
    }
    Err(Failure::Exists)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn existing() -> FileStat {
        FileStat {
            size: Some(5), uid: None, gid: None, perm: Some(0o100644), atime: None, mtime: None,
        }
    }

    #[test]
    fn lost_open_reply_never_tries_another_name() {
        for replace in [None, Some(5)] {
            let mut out = Response::default();
            let mut attempts = 0;
            let result = open_target(
                "/", "a.png", replace, &mut out,
                |_| Ok(replace.map(|_| existing())),
                |_, mode| {
                    attempts += 1;
                    assert_eq!(mode, if replace.is_some() { OpenFlags::TRUNCATE } else { OpenFlags::EXCLUSIVE });
                    Err::<(), _>(Failure::Connect)
                },
            );
            assert_eq!(result, Err(Failure::Connect));
            assert_eq!(attempts, 1);
            assert!(out.written);
        }
    }

    #[test]
    fn lookup_failure_and_collision_precede_open() {
        let mut out = Response::default();
        let result = open_target::<()>(
            "/", "a.png", None, &mut out, |_| Err(Failure::Path), |_, _| panic!("opened"),
        );
        assert_eq!(result, Err(Failure::Path));
        assert!(!out.written);
        let (name, _, _, replacing) = open_target(
            "/", "a.png", None, &mut out,
            |path| Ok((path == "/a.png").then(existing)),
            |path, mode| {
                assert_eq!(path, "/a_1.png");
                assert_eq!(mode, OpenFlags::EXCLUSIVE);
                Ok(())
            },
        ).unwrap();
        assert!(out.written && !replacing);
        assert_eq!(name, "a_1.png");
    }
}
