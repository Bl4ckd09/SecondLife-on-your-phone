"""Run the reviewed test on clean and deliberately regressed temporary copies."""
from pathlib import Path
import subprocess
import sys
import tempfile

source = Path(sys.argv[1]).resolve() / 'agent/worker'
controls = Path(__file__).resolve().parents[2] / 'agent/worker'
test = 'inbox.test.ts'
target = 'tools.ts'
before = ' || held("offer", id)'
after = ''


def check(mutant):
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp) / "worker"
        root.mkdir()
        for pattern in 'package.json *.ts'.split():
            for path in source.glob(pattern):
                relative = path.relative_to(source)
                dest = root / relative
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(path.read_bytes())
        (root / test).parent.mkdir(parents=True, exist_ok=True)
        (root / test).write_bytes((controls / test).read_bytes())
        if mutant:
            path = root / target
            original = path.read_text()
            if original.count(before) != 1:
                raise SystemExit("Review the mutation site")
            path.write_text(original.replace(before, after))
        (root.parent / "policy.json").write_bytes((source.parent / "policy.json").read_bytes())
        (root / "node_modules").symlink_to(source / "node_modules", target_is_directory=True)
        cmd = ["node_modules/.bin/tsx", test]
        assertion = "assert.equal((await tool(inbox)).offers.length, 0);"
        line, = [n for n, text in enumerate((root / test).read_text().splitlines(), 1)
                 if text.strip() == assertion]
        success = ["inbox tests passed"]
        failure = ["ERR_ASSERTION", "1 !== 0", f"inbox.test.ts:{line}:"]
        result = subprocess.run(cmd, cwd=root, text=True, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, timeout=60)
        markers = failure if mutant else success
        if result.returncode != int(mutant) or not all(m in result.stdout for m in markers):
            raise SystemExit(result.stdout or "Unexpected test exit")

check(False)
check(True)
print("Clean test passed and the expected assertion caught the regression.")
