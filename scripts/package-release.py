"""Package tracked source and a tested, unbound Worker; never deploy or publish."""
import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
import tarfile

PATH_DENY = re.compile(r"(^|/)(?:\.git|\.wrangler|node_modules|\.env(?:\..*)?|\.dev\.vars(?:\..*)?)(?:/|$)|\.(?:pem|p12|pfx|sqlite3?|db)$", re.I)
OWNER_CONFIG = re.compile(rb"appgprj_[A-Za-z0-9_-]{16,}|https?://(?:[a-z0-9-]+\.)+chatgpt\.site\b", re.I)
KEY_PATTERNS = re.compile(rb"(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|OPENCLAW1\.[A-Za-z0-9_-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)")
TRACKED_FOLDERS = {".github", ".openai", "db", "docs", "drizzle", "lib", "scripts", "tests", "worker"}
TRACKED_FILES = {".gitignore", ".npmrc", "AGENTS.md", "LICENSE", "README.md", "SECURITY.md",
                 "drizzle.config.ts", "package-lock.json", "package.json", "tsconfig.json"}
INSTALL = b"""# Install Garmin Personal MCP

This bundle contains tracked source and a prebuilt, unbound Worker. It is not a
one-click Site import. No keys, existing Site ID, database or Git history are included.

1. Extract the archive and open its folder in Codex with ChatGPT Sites access.
2. Ask: **Set up Garmin Personal MCP on a new private ChatGPT Site. Follow AGENTS.md.**
3. Enter your own credentials in that Site's managed secrets, then pin your account
   and verify the connection. Never send a credential through chat.

Codex must bind and build for your own private Site before publication. See the
[setup guide](docs/guide.md) for manual installation.
"""


def git(*args):
    return subprocess.check_output(["git", *args])


def fail(message):
    raise SystemExit(message)


def check_entry(name, data):
    if name == "README.md":
        # Permit only the explicitly public template link, never another
        # ChatGPT Site address, a credential-bearing URL, or a Site ID.
        data = re.sub(
            rb"(?<=\()https://[^\s)]+(?=\))",
            lambda match: b"" if hashlib.sha256(match[0]).hexdigest()
            == "7d5f4f4b43f2a33bb8188bbc6e4f04427f88bd8bcf8e01c73c2713f865b056f6" else match[0],
            data,
        )
    if PATH_DENY.search(name) or OWNER_CONFIG.search(data.replace(b'https://test.chatgpt.site', b'https://fixture.invalid')) or KEY_PATTERNS.search(data):
        fail(f"Forbidden release content in {name}; archive was not created.")


def source_files(commit):
    with tarfile.open(fileobj=io.BytesIO(git("archive", "--format=tar", commit))) as snapshot:
        for entry in snapshot:
            name = PurePosixPath(entry.name)
            if entry.isdir():
                continue
            if not entry.isfile() or name.is_absolute() or ".." in name.parts:
                fail("Unexpected non-regular or unsafe source entry.")
            if str(name) not in TRACKED_FILES and name.parts[0] not in TRACKED_FOLDERS:
                fail(f"Review the newly tracked path before adding it to the release: {name}")
            data = snapshot.extractfile(entry).read()
            check_entry(str(name), data)
            yield str(name), data


def build_files(dist):
    if not dist.is_dir():
        fail("Build dist/ before packaging the release.")
    for candidate in dist.rglob("*"):
        name = "dist/" + candidate.relative_to(dist).as_posix()
        if candidate.is_symlink():
            fail(f"Refusing symlink in the release: {name}")
        if candidate.is_dir():
            continue
        if not candidate.is_file():
            fail(f"Unexpected non-regular build entry: {name}")
        if name not in {"dist/server/index.js", "dist/server/wrangler.json", "dist/.openai/hosting.json"} and not name.startswith("dist/.openai/drizzle/"):
            fail(f"Review the newly built path before adding it to the release: {name}")
        data = candidate.read_bytes()
        check_entry(name, data)
        yield name, data


def write_archive(path, label, entries):
    # Drop uid/gid, timestamp, file-name and platform differences in gzip/tar headers.
    with path.open("wb") as raw, gzip.GzipFile(filename="", fileobj=raw, mtime=0, compresslevel=9) as zipped:
        with tarfile.open(fileobj=zipped, mode="w", format=tarfile.USTAR_FORMAT) as archive:
            for name, content in sorted(entries.items()):
                entry = tarfile.TarInfo(f"{label}/{name}")
                entry.size = len(content)
                entry.mode = 0o644
                archive.addfile(entry, io.BytesIO(content))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dist", type=Path, default=Path("dist"))
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--version", default="")
    args = parser.parse_args()
    if args.version and not re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", args.version):
        fail("Release version must be of the form v1.0.0.")
    if git("status", "--porcelain", "--untracked-files=no").strip():
        fail("Build from a clean, committed checkout.")
    commit = git("rev-parse", "HEAD").decode().strip()
    label = "garmin-personal-mcp-" + (args.version or commit[:12])
    package = dict(source_files(commit))
    package.update(build_files(args.dist))
    package["INSTALL.md"] = INSTALL
    required = {"AGENTS.md", "LICENSE", "package-lock.json", ".openai/hosting.json",
                "dist/.openai/hosting.json", "dist/server/wrangler.json", "dist/server/index.js"}
    if not required <= package.keys() or not any(p.startswith("dist/.openai/drizzle/") and p.endswith(".sql") for p in package):
        fail("The source or the built Worker/migrations are incomplete.")
    for name in [".openai/hosting.json", "dist/.openai/hosting.json"]:
        manifest = json.loads(package[name])
        if ("project_id" in manifest or manifest.get("d1") != "DB" or manifest.get("r2") is not None
                or manifest.get("capabilities") != ["mcp"] or set(manifest) != {"r2", "d1", "capabilities"}):
            fail(f"Expected an unbound D1/MCP manifest: {name}")
    args.out.mkdir(parents=True, exist_ok=True)
    archive = args.out / f"{label}.tar.gz"
    write_archive(archive, label, package)
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    (args.out / "SHA256SUMS.txt").write_text(f"{digest}  {archive.name}\n", encoding="utf-8")
    print(f"Created {archive.name}; SHA-256: {digest}")


if __name__ == "__main__":
    main()
