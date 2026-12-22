"""Restore the personal, non-commercial editing tools without importing old profiles."""
import json, os, shutil, subprocess, sys, tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
HOME = Path.home()
KIT = HOME / '.local/share/weiyu-vibevideo-skills'
SKILLS = HOME / '.codex/skills'
COORD = HOME / '.agents/skills/goodcase-qijing'
SOURCE = ROOT / 'skills/goodcase-qijing'
URL = 'https://github.com/sakuraoxo-clio/weiyu-vibevideo-skills.git'
REV = 'f0d5a662013b1718683a57294740e4f80236863e'
NAMES = ['behind-word-viz', 'pip-board-viz', 'remotion-cut', 'hook-opening', 'live-clip']
LOCK = HERE / 'transcription.lock.txt'
RUNTIME = KIT / 'projects/local-runtime'
PY = KIT / '.venv/bin/python'
NOTE = '''

## 本机接入说明（本地添加）

原版根目录为 ~/.local/share/weiyu-vibevideo-skills，脚本和共享资源在该目录下执行。以用户当前任务、费用及交付偏好为准。直播技能仅用公开可用的内容策划和选段部分，剪辑用 Remotion。没有用户明确要求时不向飞书或外部平台写入，不操作剪映草稿。保留作者与出处。
'''

def run(*args, cwd=KIT, capture=False):
    return subprocess.run(args, cwd=cwd, text=True, check=True,
                          stdout=subprocess.PIPE if capture else None).stdout

def require(ok, message):
    if not ok:
        raise SystemExit(message)

def absent(path):
    return not os.path.lexists(path)

def same_or_add(path, data):
    if absent(path):
        with path.open('xb') as dest:
            dest.write(data)
    else:
        require(not path.is_symlink() and path.is_file() and path.read_bytes() == data,
                f'保留不同的已有文件，请核对 {path}')

def fetch():
    if absent(KIT):
        KIT.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=KIT.parent) as temp:
            repo = Path(temp) / 'repo'
            run('git', 'init', '-q', str(repo), cwd=temp)
            run('git', 'remote', 'add', 'origin', URL, cwd=repo)
            run('git', 'fetch', '--depth=1', 'origin', REV, cwd=repo)
            run('git', 'checkout', '--detach', '-q', REV, cwd=repo)
            require(absent(KIT), f'目录已存在 {KIT}')
            repo.rename(KIT)
    require(not KIT.is_symlink() and (KIT / '.git').is_dir() and
            run('git', 'rev-parse', 'HEAD', capture=True).strip() == REV and
            not run('git', 'status', '--porcelain', '--untracked-files=no', capture=True),
            f'喂鱼目录已有其他版本或改动，已保留，请核对 {KIT}')

def prepare_skills(stage):
    # Only use files from the pinned upstream commit, never local caches or cases.
    archive = run('git', 'ls-files', '-z', '--', 'skills/', capture=True)
    for item in archive.split('\0'):
        if not item or Path(item).parts[1] not in NAMES:
            continue
        target = stage / Path(item).relative_to('skills')
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(KIT / item, target)
    for name in NAMES:
        folder = stage / name
        for doc in ['LICENSE', 'NOTICE.md']:
            shutil.copy2(KIT / doc, folder)
        (folder / 'agents').mkdir(exist_ok=True)
        (folder / 'agents/openai.yaml').write_text('policy:\n  allow_implicit_invocation: false\n')
        with (folder / 'SKILL.md').open('a') as file:
            file.write(NOTE)
        dest = SKILLS / name
        if not absent(dest):
            require(dest.is_dir() and not dest.is_symlink(), f'保留已有入口 {dest}')
            for file in folder.rglob('*'):
                if file.is_file():
                    existing = dest / file.relative_to(folder)
                    require(existing.is_file() and existing.read_bytes() == file.read_bytes(),
                            f'已保留不同的技能，请核对 {existing}')

def install_runtime():
    for directory in [KIT / '.venv', KIT / 'projects', RUNTIME, RUNTIME / 'node_modules']:
        require(not directory.is_symlink(), f'保留已有链接，请核对 {directory}')
    RUNTIME.mkdir(parents=True, exist_ok=True)
    lock = (KIT / 'tools/render_helper.lock.json').read_bytes()
    manifest = dict(json.loads(lock)['packages'][''], private=True)
    require(manifest['dependencies']['remotion'] == '4.0.529', 'Remotion 版本不匹配')
    same_or_add(RUNTIME / 'package-lock.json', lock)
    same_or_add(RUNTIME / 'package.json', json.dumps(manifest, indent=2).encode())
    same_or_add(RUNTIME / LOCK.name, LOCK.read_bytes())
    same_or_add(RUNTIME / 'smoke.jsx', (HERE / 'smoke.jsx').read_bytes())
    if absent(KIT / '.venv'):
        run(sys.executable, '-m', 'venv', '.venv')
    require(PY.is_file(), f'请核对已有虚拟环境 {PY}')
    run(PY, '-c', 'import sys; assert sys.version_info[:2]==(3,12)')
    # Refuse to downgrade or replace a different environment in place.
    run(PY, '-c', '''import sys, importlib.metadata as m
for entry in open(sys.argv[1]):
    name, wanted = entry.strip().split('==')
    try: installed = m.version(name)
    except m.PackageNotFoundError: continue
    if installed != wanted: sys.exit(f'保留已有 {name} {installed}，请先核对版本 {wanted}')''', LOCK)
    run(PY, '-m', 'pip', 'install', '--disable-pip-version-check', '-q', '-r', LOCK)
    run(PY, '-m', 'pip', 'check')
    os.environ.update(HF_HUB_DISABLE_XET='1', HF_HUB_DOWNLOAD_TIMEOUT='80', PIP_CONSTRAINT=str(LOCK))
    run('/bin/bash', 'setup.sh')
    run(PY, 'skills/remotion-cut/scripts/rc_model.py', '--check')
    run(PY, '-c', '''import io, wave, av
from faster_whisper.audio import decode_audio
f = io.BytesIO()
with wave.open(f, 'wb') as w:
    w.setparams((1, 2, 16000, 0, 'NONE', '')); w.writeframes(bytes(32000))
f.seek(0)
assert av.__version__ == '16.1.0' and len(decode_audio(f)) == 16000''')
    if absent(RUNTIME / 'node_modules'):
        with tempfile.TemporaryDirectory(dir=RUNTIME) as tmp:
            for fn in ['package.json', 'package-lock.json']:
                shutil.copy2(RUNTIME / fn, tmp)
            run('npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund', cwd=tmp)
            (Path(tmp) / 'node_modules').rename(RUNTIME / 'node_modules')
    run('npm', 'ls', '--depth=0', cwd=RUNTIME)
    cli = RUNTIME / 'node_modules/.bin/remotion'
    run(cli, 'browser', 'ensure', cwd=RUNTIME)
    with tempfile.TemporaryDirectory() as tmp:
        video = Path(tmp) / 'test.mp4'
        run(cli, 'render', 'smoke.jsx', 'Check', video, '--log=error', cwd=RUNTIME)
        count = run('ffprobe', '-v', 'error', '-count_frames', '-select_streams', 'v:0',
                    '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', video, capture=True)
        require(count.strip() == '12', '渲染检查失败')

def main():
    mode = sys.argv[1:]
    require(mode in [['--check'], ['--all'], ['--local']], '请从安装整套工作流.command 运行')
    require(sys.version_info[:2] == (3, 12), '需要 Python 3.12')
    require('av==16.1.0' in LOCK.read_text().splitlines() and (HERE / 'smoke.jsx').is_file()
            and (SOURCE / 'SKILL.md').is_file(), '安装文件不完整')
    if mode == ['--check']:
        print('本地安装文件及基础命令检查通过。未联网或注册服务。')
        return
    require(absent(COORD) or (COORD.is_symlink() and COORD.resolve() == SOURCE),
            f'请保留并先核对现有协调技能 {COORD}')
    fetch()
    SKILLS.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=SKILLS) as tmp:
        stage = Path(tmp)
        prepare_skills(stage)
        install_runtime()
        for name in NAMES:
            if absent(SKILLS / name):
                (stage / name).rename(SKILLS / name)
    if absent(COORD):
        COORD.parent.mkdir(parents=True, exist_ok=True)
        COORD.symlink_to(SOURCE, target_is_directory=True)
    print('本地工作流、喂鱼五项技能、转写解码和 12 帧渲染检查通过。')

if __name__ == '__main__':
    main()
