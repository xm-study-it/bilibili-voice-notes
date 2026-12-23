"""Build both distributions from a single snapshot of the tracked extension."""
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

manifest = Path("extension/manifest.json")
package = Path("package.json")
def read_version(path):
    return json.loads(path.read_text(encoding="utf8"))["version"]

if sys.argv[1:2] == ["--version"]:
    version = sys.argv[2] if len(sys.argv) == 3 else ""
    if not re.fullmatch(r"(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){2}", version) or max(map(int, version.split("."))) > 65535 or version == "0.0.0":
        sys.exit("请输入三段数字版本号，例如 0.1.6")
    for path in (package, manifest):
        data = json.loads(path.read_text(encoding="utf8"))
        data["version"] = version
        path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf8")
    sys.exit(0)

version = read_version(manifest)
if version != read_version(package):
    sys.exit("版本不一致，请用 npm run version:set -- x.y.z 同步")
def git(*args):
    return subprocess.check_output(["git", *args]).decode().strip()

if git("status", "--porcelain", "--", "extension", "package.json", "scripts"):
    sys.exit("打包前请先提交扩展、版本号和构建脚本的改动")
commit = git("rev-parse", "HEAD")
paths = git("ls-tree", "-rz", "--name-only", commit, "extension").rstrip("\0").split("\0")
snapshot = {p[len("extension/"):]: subprocess.check_output(["git", "show", commit + ":" + p]) for p in paths}
if json.loads(snapshot["manifest.json"])["version"] != version:
    sys.exit("工作区与提交版本不一致")
out = Path("dist")
out.mkdir(exist_ok=True)
base = "口述标注-v" + version
receipt = {"version": version, "commit": commit, "files": len(snapshot), "sha256": {}}
with tempfile.TemporaryDirectory(dir=out) as tmp:
    for suffix, prefix in [(".zip", "extension/"), ("-cws.zip", "")]:
        path = Path(tmp) / (base + suffix)
        with ZipFile(path, "w") as z:
            for name, content in sorted(snapshot.items()):
                info = ZipInfo(prefix + name)
                info.external_attr = 0o100644 << 16
                z.writestr(info, content, compress_type=ZIP_DEFLATED)
        with ZipFile(path) as z:
            if sorted(z.namelist()) != sorted(prefix + n for n in snapshot) or any(z.read(prefix + n) != data for n, data in snapshot.items()):
                sys.exit("文件校验失败 " + path.name)
        receipt["sha256"][path.name] = hashlib.sha256(path.read_bytes()).hexdigest()
    report = Path(tmp) / (base + ".json")
    report.write_text(json.dumps(receipt, ensure_ascii=False, indent=2) + "\n", encoding="utf8")
    for filename in [*receipt["sha256"], report.name]:
        (Path(tmp) / filename).replace(out / filename)
        print(out / filename)
