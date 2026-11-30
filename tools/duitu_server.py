from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse


ROOT = Path(__file__).resolve().parents[1]
WEB_ROOT = ROOT / "design" / "design5"
OCR_SCRIPT = ROOT / "tools" / "ocr-image-winrt.ps1"
DEFAULT_POPPLER = Path(
    r"C:\Users\XJRL\.cache\codex-runtimes\codex-primary-runtime"
    r"\dependencies\native\poppler\Library\bin"
)
MAX_BODY_BYTES = 500 * 1024 * 1024
OCR_CACHE: dict[str, dict] = {}
IMAGE_CACHE: dict[str, dict] = {}


def find_executable(name: str, fallback_dir: Path | None = None) -> str | None:
    found = shutil.which(name)
    if found:
        return found
    if fallback_dir:
        candidate = fallback_dir / f"{name}.exe"
        if candidate.exists():
            return str(candidate)
    return None


PDFINFO = find_executable("pdfinfo", DEFAULT_POPPLER)
PDFTOPPM = find_executable("pdftoppm", DEFAULT_POPPLER)
POWERSHELL = find_executable("powershell")


def pdf_page_count(pdf_path: Path) -> int:
    if not PDFINFO:
        raise RuntimeError("未找到 pdfinfo，无法读取 PDF 页数。")
    process = subprocess.run(
        [PDFINFO, str(pdf_path)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=30,
    )
    if process.returncode != 0:
        raise RuntimeError("PDF 页数读取失败。")
    match = re.search(r"^Pages:\s+(\d+)", process.stdout, re.MULTILINE)
    if not match:
        raise RuntimeError("PDF 页数读取失败。")
    return int(match.group(1))


def ocr_image(image_path: Path, rotation: int = 0, title_block: bool = False) -> dict:
    if not POWERSHELL:
        raise RuntimeError("未找到 Windows PowerShell，无法启用 OCR。")
    command = [
        POWERSHELL,
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        str(OCR_SCRIPT),
        "-ImagePath",
        str(image_path),
        "-Rotation",
        str(rotation),
    ]
    if title_block:
        command.append("-TitleBlock")
    process = subprocess.run(
        command,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=90,
    )
    if process.returncode != 0:
        detail = (process.stderr or process.stdout or "").strip()
        raise RuntimeError(f"OCR 识别失败：{detail[:300]}")
    try:
        result = json.loads(process.stdout)
        return normalize_ocr_coordinates(result)
    except json.JSONDecodeError as error:
        raise RuntimeError("OCR 服务返回了无效数据。") from error


def normalize_ocr_coordinates(result: dict) -> dict:
    source_width = result.get("sourceWidth")
    source_height = result.get("sourceHeight")
    rotation = int(result.get("rotation") or 0)
    crop = result.get("titleBlockCrop")
    crop_scale = float(crop.get("scale") or 1) if crop else 1
    if not source_width or not source_height or (rotation == 0 and not crop):
        return result
    for line in result.get("lines", []):
        for word in line.get("words", []):
            x = float(word["x"]) / crop_scale + (float(crop["x"]) if crop else 0)
            y = float(word["y"]) / crop_scale + (float(crop["y"]) if crop else 0)
            width = float(word["width"]) / crop_scale
            height = float(word["height"]) / crop_scale
            if rotation == 90:
                word["x"], word["y"], word["width"], word["height"] = (
                    y,
                    source_height - x - width,
                    height,
                    width,
                )
            elif rotation == 180:
                word["x"], word["y"] = (
                    source_width - x - width,
                    source_height - y - height,
                )
            elif rotation == 270:
                word["x"], word["y"], word["width"], word["height"] = (
                    source_width - y - height,
                    x,
                    height,
                    width,
                )
            else:
                word["x"], word["y"] = x, y
    result["width"] = source_width
    result["height"] = source_height
    result["rotation"] = rotation
    return result


def ocr_score(result: dict) -> float:
    texts = [line.get("text", "") for line in result.get("lines", [])]
    joined = "".join(texts)
    cjk = len(re.findall(r"[\u4e00-\u9fff]", joined))
    drawing_numbers = len(re.findall(r"(?:建施|结施|水施|电施|给施)", joined))
    keywords = sum(joined.count(word) for word in ["工程", "图号", "图名", "日期", "版次", "设计", "别墅"])
    return cjk + drawing_numbers * 120 + keywords * 30 + len(texts) * 2


def detect_rotation(image_path: Path) -> int:
    scores: list[tuple[float, int]] = []
    for rotation in (270, 90, 0, 180):
        try:
            recognized = ocr_image(image_path, rotation, title_block=True)
            scores.append((ocr_score(recognized), rotation))
        except RuntimeError:
            continue
    if not scores:
        raise RuntimeError("图纸方向识别失败。")
    return max(scores)[1]


def ocr_pdf(pdf_bytes: bytes, page_numbers: list[int], mode: str = "title-block", dpi: int | None = None) -> dict:
    if not PDFTOPPM:
        raise RuntimeError("未找到 pdftoppm，无法渲染扫描 PDF。")
    if not page_numbers:
        raise RuntimeError("没有指定需要 OCR 的页面。")

    if dpi is None:
        dpi = 240 if mode == "title-block" else 144
    cache_key = hashlib.sha256(
        pdf_bytes + f"\0{mode}\0{dpi}\0{','.join(map(str, page_numbers))}".encode("ascii")
    ).hexdigest()
    if cache_key in OCR_CACHE:
        return OCR_CACHE[cache_key]
    pages: list[dict] = []
    language = None
    document_rotation = 0 if mode == "catalog" else None
    with tempfile.TemporaryDirectory(prefix="duitu-ocr-") as temp_dir:
        temp = Path(temp_dir)
        pdf_path = temp / "source.pdf"
        pdf_path.write_bytes(pdf_bytes)
        total_pages = pdf_page_count(pdf_path)
        for page_number in page_numbers:
            if page_number < 1 or page_number > total_pages:
                continue
            prefix = temp / f"page-{page_number}"
            process = subprocess.run(
                [
                    PDFTOPPM,
                    "-f",
                    str(page_number),
                    "-l",
                    str(page_number),
                    "-singlefile",
                    "-png",
                    "-r",
                    str(dpi),
                    str(pdf_path),
                    str(prefix),
                ],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=90,
            )
            image_path = Path(f"{prefix}.png")
            if process.returncode != 0 or not image_path.exists():
                pages.append(
                    {
                        "page_number": page_number,
                        "error": "页面渲染失败。",
                    }
                )
                continue
            if document_rotation is None:
                document_rotation = detect_rotation(image_path)
            recognized = ocr_image(
                image_path,
                rotation=document_rotation,
                title_block=(mode == "title-block"),
            )
            language = recognized.get("language") or language
            pages.append(
                {
                    "page_number": page_number,
                    "width": recognized.get("width"),
                    "height": recognized.get("height"),
                    "rotation": recognized.get("rotation", 0),
                    "lines": recognized.get("lines", []),
                }
            )
    result = {
        "engine": "Windows.Media.Ocr",
        "language": language or "unknown",
        "dpi": dpi,
        "mode": mode,
        "rotation": document_rotation,
        "pages": pages,
    }
    OCR_CACHE[cache_key] = result
    return result


def render_pdf_pages(pdf_bytes: bytes, page_numbers: list[int], dpi: int = 100) -> dict:
    if not PDFTOPPM:
        raise RuntimeError("未找到 pdftoppm，无法渲染 PDF。")
    cache_key = hashlib.sha256(
        pdf_bytes + f"\0render\0{dpi}\0{','.join(map(str, page_numbers))}".encode("ascii")
    ).hexdigest()
    if cache_key in IMAGE_CACHE:
        return IMAGE_CACHE[cache_key]
    result_pages: list[dict] = []
    with tempfile.TemporaryDirectory(prefix="duitu-render-") as temp_dir:
        temp = Path(temp_dir)
        pdf_path = temp / "source.pdf"
        pdf_path.write_bytes(pdf_bytes)
        total_pages = pdf_page_count(pdf_path)
        for page_number in page_numbers:
            if page_number < 1 or page_number > total_pages:
                continue
            prefix = temp / f"page-{page_number}"
            process = subprocess.run(
                [
                    PDFTOPPM,
                    "-f",
                    str(page_number),
                    "-l",
                    str(page_number),
                    "-singlefile",
                    "-jpeg",
                    "-r",
                    str(dpi),
                    str(pdf_path),
                    str(prefix),
                ],
                capture_output=True,
                timeout=90,
            )
            image_path = Path(f"{prefix}.jpg")
            if process.returncode != 0 or not image_path.exists():
                continue
            payload = base64.b64encode(image_path.read_bytes()).decode("ascii")
            result_pages.append(
                {
                    "page_number": page_number,
                    "data_url": f"data:image/jpeg;base64,{payload}",
                }
            )
    result = {"ok": True, "dpi": dpi, "pages": result_pages}
    IMAGE_CACHE[cache_key] = result
    return result


class Handler(BaseHTTPRequestHandler):
    server_version = "DuituLocal/1.0"

    def log_message(self, fmt: str, *args) -> None:
        # Keep the launcher console focused on service readiness.
        return

    def send_json(self, payload: dict, status: int = HTTPStatus.OK) -> None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        route = unquote(urlparse(self.path).path)
        if route == "/api/health":
            self.send_json(
                {
                    "ok": bool(PDFINFO and PDFTOPPM and POWERSHELL),
                    "ocr": "Windows.Media.Ocr",
                    "pdfRenderer": "pdftoppm" if PDFTOPPM else None,
                }
            )
            return
        if route in {"/", "/app-v4", "/app-v4/"}:
            route = "/index.html"
        relative = route.lstrip("/")
        target = (WEB_ROOT / relative).resolve()
        if WEB_ROOT.resolve() not in target.parents and target != WEB_ROOT.resolve():
            self.send_error(HTTPStatus.FORBIDDEN)
            return
        if not target.is_file():
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        content_types = {
            ".html": "text/html; charset=utf-8",
            ".js": "text/javascript; charset=utf-8",
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".png": "image/png",
            ".pdf": "application/pdf",
            ".json": "application/json",
        }
        content_type = content_types.get(target.suffix.lower(), "application/octet-stream")
        data = target.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self) -> None:
        route = urlparse(self.path).path
        if route not in {"/api/ocr-pdf", "/api/render-pdf"}:
            self.send_json({"ok": False, "error": "接口不存在。"}, HTTPStatus.NOT_FOUND)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0:
                raise ValueError("PDF 内容为空。")
            if length > MAX_BODY_BYTES:
                raise ValueError("PDF 超过大小限制。")
            pdf_bytes = self.rfile.read(length)
            page_header = self.headers.get("X-Duitu-Pages", "").strip()
            pages = []
            if page_header:
                pages = [int(value) for value in page_header.split(",") if value.strip()]
            if not pages:
                with tempfile.NamedTemporaryFile(suffix=".pdf") as temp_pdf:
                    temp_pdf.write(pdf_bytes)
                    temp_pdf.flush()
                    pages = list(range(1, pdf_page_count(Path(temp_pdf.name)) + 1))
            if route == "/api/render-pdf":
                result = render_pdf_pages(pdf_bytes, pages)
            else:
                mode = self.headers.get("X-Duitu-Mode", "title-block").strip().lower()
                if mode not in {"catalog", "title-block", "full"}:
                    mode = "title-block"
                result = ocr_pdf(pdf_bytes, pages, mode=mode)
            self.send_json({"ok": True, **result})
        except Exception as error:
            self.send_json({"ok": False, "error": str(error)}, HTTPStatus.BAD_REQUEST)


def main() -> None:
    parser = argparse.ArgumentParser(description="Duitu local web and OCR server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"Duitu local site: http://{args.host}:{args.port}/", flush=True)
    print(f"OCR: Windows.Media.Ocr | renderer: {PDFTOPPM or 'missing'}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
