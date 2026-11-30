from __future__ import annotations

import hashlib
import json
import subprocess
import tempfile
from datetime import date
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SOURCE_DIR = ROOT / '测试图纸'
OUTPUT_DIR = ROOT / 'design' / 'design5' / 'demo' / 'tengqiao'
OCR_SCRIPT = ROOT / 'tools' / 'ocr-image-winrt.ps1'
POPPLER = Path(r'C:\Users\XJRL\.cache\codex-runtimes\codex-primary-runtime\dependencies\native\poppler\Library\bin')
SOURCES = {'v1': SOURCE_DIR / '藤桥别墅平面图-1.pdf', 'v2': SOURCE_DIR / '藤桥别墅平面图-2.pdf'}


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def ocr_json(image: Path, rotation: int) -> dict:
    process = subprocess.run([
        'powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass',
        '-File', str(OCR_SCRIPT), '-ImagePath', str(image), '-Rotation', str(rotation)
    ], capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=120)
    if process.returncode != 0:
        raise RuntimeError(process.stderr or process.stdout)
    return json.loads(process.stdout)


def ocr_score(result: dict) -> int:
    texts = [line.get('text', '') for line in result.get('lines', [])]
    joined = ''.join(texts)
    cjk = sum(1 for char in joined if '\u4e00' <= char <= '\u9fff')
    keywords = sum(joined.count(word) for word in ['工程', '图号', '图名', '平面图', '卧室', '书房', '客厅'])
    return cjk + keywords * 20


def detect_rotation(image: Path) -> int:
    candidates = []
    for rotation in (270, 90, 0, 180):
        result = ocr_json(image, rotation)
        candidates.append((ocr_score(result), rotation))
    return max(candidates)[1]


def orient(image: Image.Image, rotation: int) -> Image.Image:
    mapping = {
        0: None,
        90: Image.Transpose.ROTATE_270,
        180: Image.Transpose.ROTATE_180,
        270: Image.Transpose.ROTATE_90,
    }
    operation = mapping[rotation]
    return image if operation is None else image.transpose(operation)


def build_page(temp: Path, version: str, source: Path) -> tuple[dict, int, str]:
    prefix = temp / version
    subprocess.run([
        str(POPPLER / 'pdftoppm.exe'), '-f', '1', '-l', '1', '-singlefile',
        '-png', '-r', '300', str(source), str(prefix)
    ], check=True, capture_output=True)
    raw = Path(str(prefix) + '.png')
    original = Image.open(raw).convert('RGB')
    rotation = detect_rotation(raw)
    display = orient(original, rotation)
    if display.width <= display.height:
        raise RuntimeError(f'{source.name} 矫正后仍不是横向页面')
    display_300 = temp / f'{version}-landscape-300.png'
    display.save(display_300, 'PNG')
    ocr = ocr_json(display_300, 0)
    if not ocr.get('lines'):
        raise RuntimeError(f'{source.name} OCR 未返回文字')
    thumb = display.copy()
    thumb.thumbnail((2400, 2400), Image.Resampling.LANCZOS)
    image_name = f'{version}-page-1.jpg'
    thumb.save(OUTPUT_DIR / image_name, 'JPEG', quality=88, optimize=True)
    page = {
        'image': f'demo/tengqiao/{image_name}',
        'image_width': thumb.width,
        'image_height': thumb.height,
        'width': ocr['width'],
        'height': ocr['height'],
        'ocr_width': ocr['width'],
        'ocr_height': ocr['height'],
        'rotation': 0,
        'detected_rotation': rotation,
        'lines': ocr['lines'],
    }
    return page, rotation, sha256(source)


def main() -> None:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    manifest = {
        'schema_version': 1,
        'case_id': 'tengqiao-r1',
        'project_name': '藤桥别墅',
        'verified_drawing_no': '建施-03',
        'generated_at': date.today().isoformat(),
        'ocr': {'engine': 'Windows.Media.Ocr', 'language': 'zh-Hans-CN', 'dpi': 300},
        'focus_rules': [
            {'old_text': '底层平面图', 'new_text': '一层平面图'},
            {'old_text': '卧室', 'new_text': '书房'},
        ],
        'files': {},
    }
    rotations = []
    with tempfile.TemporaryDirectory(prefix='duitu-tengqiao-') as temp_name:
        temp = Path(temp_name)
        for version, source in SOURCES.items():
            if not source.is_file():
                raise FileNotFoundError(source)
            target_pdf = OUTPUT_DIR / f'{version}.pdf'
            target_pdf.write_bytes(source.read_bytes())
            page, rotation, digest = build_page(temp, version, source)
            rotations.append(rotation)
            manifest['files'][version] = {
                'name': source.name,
                'sha256': digest,
                'pdf': f'demo/tengqiao/{version}.pdf',
                'pages': [page],
            }
    manifest['ocr']['rotation_correction'] = sorted(set(rotations))
    payload = json.dumps(manifest, ensure_ascii=False, separators=(',', ':'))
    (OUTPUT_DIR / 'case.js').write_text(f'globalThis.DUITU_TENGQIAO_CASE = {payload};\n', encoding='utf-8')
    print('Built static Tengqiao case')


if __name__ == '__main__':
    main()
