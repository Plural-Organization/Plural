// Git in a hosted session's folder, for the Changes panel. Every command runs with an argument list
// (never a shell string), in the folder, and every path it touches is checked to stay inside that
// folder. Nothing here pushes, resets hard or cleans.

use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::Serialize;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// Git's empty tree: what a repository without commits is compared against.
const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const MAX_DIFF: usize = 2_000_000;

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum ChangeGroup {
    Modified,
    Added,
    Deleted,
    Untracked,
}

#[derive(Debug, Clone, Serialize)]
pub struct ChangedFile {
    pub path: String,
    /// The old path of a rename.
    pub from: Option<String>,
    pub group: ChangeGroup,
    pub staged: bool,
    pub unstaged: bool,
    pub added: u64,
    pub removed: u64,
    pub binary: bool,
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum GitStatus {
    NoRepo {
        repo: bool,
    },
    Repo {
        repo: bool,
        branch: Option<String>,
        upstream: Option<String>,
        ahead: u64,
        behind: u64,
        #[serde(rename = "hasHead")]
        has_head: bool,
        files: Vec<ChangedFile>,
    },
}

struct Run {
    code: i32,
    out: String,
    err: String,
}

async fn git(cwd: &Path, args: &[&str], input: Option<&str>) -> Run {
    let spawned = tokio::process::Command::new("git")
        .args(["-c", "core.quotepath=off", "-c", "color.ui=false"])
        .args(args)
        .current_dir(cwd)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn();
    let mut child = match spawned {
        Ok(child) => child,
        Err(error) => return Run { code: 1, out: String::new(), err: error.to_string() },
    };
    if let (Some(text), Some(mut stdin)) = (input, child.stdin.take()) {
        let _ = stdin.write_all(text.as_bytes()).await;
    }
    let mut stdout = child.stdout.take().expect("piped");
    let mut stderr = child.stderr.take().expect("piped");
    let work = async {
        let mut out = Vec::new();
        let mut err = Vec::new();
        let (_, _, status) = tokio::join!(stdout.read_to_end(&mut out), stderr.read_to_end(&mut err), child.wait());
        Run {
            code: status.ok().and_then(|status| status.code()).unwrap_or(1),
            out: String::from_utf8_lossy(&out).into(),
            err: String::from_utf8_lossy(&err).into(),
        }
    };
    tokio::time::timeout(Duration::from_secs(30), work).await.unwrap_or(Run { code: 1, out: String::new(), err: "git did not finish in time".into() })
}

fn failed(run: &Run, fallback: &str) -> String {
    let text = if run.err.trim().is_empty() { run.out.trim() } else { run.err.trim() };
    text.lines().rfind(|line| !line.is_empty()).unwrap_or(fallback).to_string()
}

/// The path relative to the folder, refused when it would leave the folder.
pub fn inside(folder: &Path, path: &str) -> Result<PathBuf, String> {
    let outside = || "that path is not in the project folder".to_string();
    if path.is_empty() || path.contains('\0') || Path::new(path).is_absolute() {
        return Err(outside());
    }
    let root = std::fs::canonicalize(folder).map_err(|_| outside())?;
    // Resolved by its text first, as `path.resolve` does.
    let mut parts: Vec<String> = Vec::new();
    for component in Path::new(path).components() {
        match component {
            Component::Normal(part) => parts.push(part.to_string_lossy().into()),
            Component::CurDir => {}
            Component::ParentDir => {
                if parts.pop().is_none() {
                    return Err(outside());
                }
            }
            _ => return Err(outside()),
        }
    }
    if parts.is_empty() {
        return Err(outside());
    }
    // The text of the path is not enough: a folder on the way may be a link to somewhere else (the
    // agent can make one), so every folder on the way must be a real folder inside the root.
    let mut at = root.clone();
    for part in &parts[..parts.len() - 1] {
        at.push(part);
        let Ok(info) = std::fs::symlink_metadata(&at) else { break };
        if info.file_type().is_symlink() || !info.is_dir() {
            return Err("that path goes through a link out of the project folder".into());
        }
    }
    Ok(parts.iter().collect())
}

fn rel_text(rel: &Path) -> String {
    rel.to_string_lossy().into_owned()
}

async fn has_head(folder: &Path) -> bool {
    git(folder, &["rev-parse", "--verify", "--quiet", "HEAD"], None).await.code == 0
}

fn count_lines(folder: &Path, rel: &str) -> (u64, bool) {
    let full = folder.join(rel);
    let Ok(info) = std::fs::symlink_metadata(&full) else { return (0, false) };
    if !info.is_file() {
        return (0, false);
    }
    if info.len() > 4_000_000 {
        return (0, true);
    }
    let Ok(data) = std::fs::read(&full) else { return (0, false) };
    if data[..data.len().min(8000)].contains(&0) {
        return (0, true);
    }
    let text = String::from_utf8_lossy(&data);
    if text.is_empty() {
        return (0, false);
    }
    let lines = text.split('\n').count() as u64 - u64::from(text.ends_with('\n'));
    (lines, false)
}

pub async fn status(folder: &Path) -> Result<GitStatus, String> {
    if git(folder, &["rev-parse", "--show-toplevel"], None).await.code != 0 {
        return Ok(GitStatus::NoRepo { repo: false });
    }
    let head = has_head(folder).await;
    // Git names paths from the repository's top; the panel names them from the session folder.
    let prefix = git(folder, &["rev-parse", "--show-prefix"], None).await.out.trim().to_string();
    let local = |path: &str| -> String {
        if !prefix.is_empty() && path.starts_with(&prefix) {
            path[prefix.len()..].to_string()
        } else {
            path.to_string()
        }
    };
    let run = git(folder, &["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--", "."], None).await;
    if run.code != 0 {
        return Err(failed(&run, "git status failed"));
    }
    let mut branch = None;
    let mut upstream = None;
    let (mut ahead, mut behind) = (0, 0);
    let mut files: Vec<ChangedFile> = Vec::new();
    let fields: Vec<&str> = run.out.split('\0').collect();
    let mut index = 0;
    while index < fields.len() {
        let entry = fields[index];
        index += 1;
        if entry.is_empty() {
            continue;
        }
        if let Some(name) = entry.strip_prefix("# branch.head ") {
            branch = (name != "(detached)").then(|| name.to_string());
        } else if let Some(name) = entry.strip_prefix("# branch.upstream ") {
            upstream = Some(name.to_string());
        } else if let Some(counts) = entry.strip_prefix("# branch.ab ") {
            for part in counts.split_whitespace() {
                if let Some(n) = part.strip_prefix('+') {
                    ahead = n.parse().unwrap_or(0);
                } else if let Some(n) = part.strip_prefix('-') {
                    behind = n.parse().unwrap_or(0);
                }
            }
        } else if entry.starts_with("1 ") || entry.starts_with("2 ") {
            let parts: Vec<&str> = entry.split(' ').collect();
            let xy: Vec<char> = parts.get(1).unwrap_or(&"..").chars().collect();
            let renamed = entry.starts_with("2 ");
            let path = local(&parts.get(if renamed { 9 } else { 8 }..).map(|rest| rest.join(" ")).unwrap_or_default());
            let from = if renamed {
                let old = fields.get(index).copied().unwrap_or("");
                index += 1;
                Some(local(old))
            } else {
                None
            };
            let (x, y) = (xy.first().copied().unwrap_or('.'), xy.get(1).copied().unwrap_or('.'));
            let group = if x == 'D' || y == 'D' {
                ChangeGroup::Deleted
            } else if x == 'A' || renamed {
                ChangeGroup::Added
            } else {
                ChangeGroup::Modified
            };
            files.push(ChangedFile { path, from, group, staged: x != '.', unstaged: y != '.', added: 0, removed: 0, binary: false });
        } else if entry.starts_with("u ") {
            let parts: Vec<&str> = entry.split(' ').collect();
            let path = local(&parts.get(10..).map(|rest| rest.join(" ")).unwrap_or_default());
            files.push(ChangedFile { path, from: None, group: ChangeGroup::Modified, staged: false, unstaged: true, added: 0, removed: 0, binary: false });
        } else if let Some(path) = entry.strip_prefix("? ") {
            let path = local(path);
            let (added, binary) = count_lines(folder, &path);
            files.push(ChangedFile { path, from: None, group: ChangeGroup::Untracked, staged: false, unstaged: true, added, removed: 0, binary });
        }
    }
    // Line counts against the last commit, staged and unstaged together.
    let numstat = git(folder, &["diff", if head { "HEAD" } else { EMPTY_TREE }, "--numstat", "-z", "-M", "--", "."], None).await;
    if numstat.code == 0 {
        let parts: Vec<&str> = numstat.out.split('\0').collect();
        let mut index = 0;
        while index < parts.len() {
            let line = parts[index];
            let mut columns = line.splitn(3, '\t');
            let (Some(added), Some(removed), Some(path)) = (columns.next(), columns.next(), columns.next()) else {
                index += 1;
                continue;
            };
            let numeric = |text: &str| text == "-" || (!text.is_empty() && text.bytes().all(|b| b.is_ascii_digit()));
            if !numeric(added) || !numeric(removed) {
                index += 1;
                continue;
            }
            let mut path = path.to_string();
            // A rename: "a\tb\t" then the old and the new path as their own fields.
            if path.is_empty() {
                index += 2;
                path = parts.get(index).copied().unwrap_or("").to_string();
            }
            index += 1;
            let wanted = local(&path);
            if let Some(file) = files.iter_mut().find(|file| file.path == wanted) {
                file.binary = added == "-";
                file.added = if file.binary { 0 } else { added.parse().unwrap_or(0) };
                file.removed = if file.binary { 0 } else { removed.parse().unwrap_or(0) };
            }
        }
    }
    files.sort_by(|a, b| a.group.cmp(&b.group).then_with(|| a.path.to_lowercase().cmp(&b.path.to_lowercase()).then_with(|| a.path.cmp(&b.path))));
    Ok(GitStatus::Repo { repo: true, branch, upstream, ahead, behind, has_head: head, files })
}

/// The file's change as a unified diff: against the last commit, or all added when untracked.
pub async fn diff(folder: &Path, path: &str) -> Result<String, String> {
    let rel = rel_text(&inside(folder, path)?);
    let head = has_head(folder).await;
    let tracked = git(folder, &["ls-files", "--error-unmatch", "--", &rel], None).await.code == 0
        || (head && git(folder, &["cat-file", "-e", &format!("HEAD:{rel}")], None).await.code == 0);
    let mut run = if tracked {
        git(folder, &["diff", if head { "HEAD" } else { EMPTY_TREE }, "--no-ext-diff", "-M", "--", &rel], None).await
    } else {
        // `--no-index` answers 1 when the files differ, which they always do here.
        let mut run = git(folder, &["diff", "--no-index", "--no-ext-diff", "--", "/dev/null", &rel], None).await;
        if run.code == 1 {
            run.code = 0;
        }
        run
    };
    if run.code != 0 {
        return Err(failed(&run, "git diff failed"));
    }
    if run.out.len() > MAX_DIFF {
        let mut cut = MAX_DIFF;
        while !run.out.is_char_boundary(cut) {
            cut -= 1;
        }
        run.out.truncate(cut);
    }
    Ok(run.out)
}

/// Puts one file back the way the last commit has it; an untracked file is deleted.
pub async fn discard_file(folder: &Path, path: &str) -> Result<(), String> {
    let rel = rel_text(&inside(folder, path)?);
    let in_head = has_head(folder).await && git(folder, &["cat-file", "-e", &format!("HEAD:{rel}")], None).await.code == 0;
    if in_head {
        let run = git(folder, &["checkout", "HEAD", "--", &rel], None).await;
        return if run.code == 0 { Ok(()) } else { Err(failed(&run, "could not discard the file")) };
    }
    // Not in the last commit: drop it from the index if it is there, then delete the file.
    if git(folder, &["ls-files", "--error-unmatch", "--", &rel], None).await.code == 0 {
        let run = git(folder, &["rm", "--cached", "--quiet", "-f", "--", &rel], None).await;
        if run.code != 0 {
            return Err(failed(&run, "could not discard the file"));
        }
    }
    let full = std::fs::canonicalize(folder).map_err(|error| error.to_string())?.join(&rel);
    match std::fs::symlink_metadata(&full) {
        Ok(info) if info.is_file() => std::fs::remove_file(&full).map_err(|error| error.to_string()),
        Ok(_) => Err("only files can be discarded here".into()),
        Err(_) => Ok(()),
    }
}

/// Reverses one hunk in the working tree. The hunk must still be in the file's current diff.
pub async fn discard_hunk(folder: &Path, path: &str, hunk: &str) -> Result<(), String> {
    let rel = rel_text(&inside(folder, path)?);
    let current = diff(folder, &rel).await?;
    let gone = || "that change is no longer there; refresh and try again".to_string();
    let at = if current.starts_with("@@ ") { Some(0) } else { current.find("\n@@ ").map(|at| at + 1) };
    let Some(at) = at else { return Err(gone()) };
    if !hunk.starts_with("@@ ") {
        return Err(gone());
    }
    let header = &current[..at];
    let body = if hunk.ends_with('\n') { hunk.to_string() } else { format!("{hunk}\n") };
    if !current.contains(&body) {
        return Err(gone());
    }
    if header.lines().any(|line| line.starts_with("new file mode")) {
        return Err("discard the whole file instead".into());
    }
    let run = git(folder, &["apply", "-R", "--whitespace=nowarn", "-"], Some(&format!("{header}{body}"))).await;
    if run.code == 0 {
        Ok(())
    } else {
        Err(failed(&run, "could not discard that change"))
    }
}

pub async fn stage(folder: &Path, paths: &[String]) -> Result<(), String> {
    let rels = paths.iter().map(|path| inside(folder, path).map(|rel| rel_text(&rel))).collect::<Result<Vec<_>, _>>()?;
    if rels.is_empty() {
        return Ok(());
    }
    let mut args = vec!["add", "-A", "--"];
    args.extend(rels.iter().map(String::as_str));
    let run = git(folder, &args, None).await;
    if run.code == 0 {
        Ok(())
    } else {
        Err(failed(&run, "could not stage"))
    }
}

pub async fn unstage(folder: &Path, paths: &[String]) -> Result<(), String> {
    let rels = paths.iter().map(|path| inside(folder, path).map(|rel| rel_text(&rel))).collect::<Result<Vec<_>, _>>()?;
    if rels.is_empty() {
        return Ok(());
    }
    let mut args: Vec<&str> = if has_head(folder).await { vec!["restore", "--staged", "--"] } else { vec!["rm", "--cached", "--quiet", "-r", "--"] };
    args.extend(rels.iter().map(String::as_str));
    let run = git(folder, &args, None).await;
    if run.code == 0 {
        Ok(())
    } else {
        Err(failed(&run, "could not unstage"))
    }
}

/// Commits what is staged, or every change in the folder when `all` is set.
pub async fn commit(folder: &Path, message: &str, all: bool) -> Result<String, String> {
    let text = message.trim();
    if text.is_empty() {
        return Err("write a commit message first".into());
    }
    if all {
        let add = git(folder, &["add", "-A", "--", "."], None).await;
        if add.code != 0 {
            return Err(failed(&add, "could not stage the changes"));
        }
    }
    let run = git(folder, &["commit", "-F", "-"], Some(&format!("{text}\n"))).await;
    if run.code != 0 {
        return Err(failed(&run, "the commit failed"));
    }
    Ok(git(folder, &["rev-parse", "--short", "HEAD"], None).await.out.trim().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_stay_inside() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("src")).unwrap();
        assert_eq!(inside(dir.path(), "src/a.rs").unwrap(), PathBuf::from("src/a.rs"));
        assert_eq!(inside(dir.path(), "src/../b.rs").unwrap(), PathBuf::from("b.rs"));
        assert!(inside(dir.path(), "../x").is_err());
        assert!(inside(dir.path(), "/etc/passwd").is_err());
        assert!(inside(dir.path(), "").is_err());
        assert!(inside(dir.path(), ".").is_err());
        std::os::unix::fs::symlink("/tmp", dir.path().join("out")).unwrap();
        assert!(inside(dir.path(), "out/x").unwrap_err().contains("link"));
    }

    #[tokio::test]
    async fn status_diff_stage_and_commit() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        for args in [vec!["init", "-q"], vec!["config", "user.email", "t@example.com"], vec!["config", "user.name", "t"]] {
            assert_eq!(git(folder, &args, None).await.code, 0);
        }
        std::fs::write(folder.join("a.txt"), "one\ntwo\n").unwrap();
        let GitStatus::Repo { files, has_head, .. } = status(folder).await.unwrap() else { panic!("a repo") };
        assert!(!has_head);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].group, ChangeGroup::Untracked);
        assert_eq!(files[0].added, 2);
        stage(folder, &["a.txt".into()]).await.unwrap();
        let sha = commit(folder, "first", false).await.unwrap();
        assert!(!sha.is_empty());
        std::fs::write(folder.join("a.txt"), "one\nTWO\n").unwrap();
        let GitStatus::Repo { files, .. } = status(folder).await.unwrap() else { panic!("a repo") };
        assert_eq!((files[0].added, files[0].removed), (1, 1));
        let patch = diff(folder, "a.txt").await.unwrap();
        let hunk = &patch[patch.find("@@ ").unwrap()..];
        discard_hunk(folder, "a.txt", hunk).await.unwrap();
        assert_eq!(std::fs::read_to_string(folder.join("a.txt")).unwrap(), "one\ntwo\n");
    }
}
