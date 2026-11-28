#!/usr/bin/env python3
"""Renders the guide to PDF. Runs twice: the first pass finds which page each
section starts on, the second writes those numbers into the contents page.
Needs chromium and pdftotext. Run from anywhere: python3 docs/build-guide.py"""
import pathlib, re, subprocess, tempfile

docs = pathlib.Path(__file__).resolve().parent
source = (docs / 'architecture-and-costs.html').read_text(encoding='utf-8')
out = docs / 'Hornburg-how-it-is-built.pdf'

def render(html: str) -> None:
    with tempfile.NamedTemporaryFile('w', suffix='.html', dir=docs, delete=False, encoding='utf-8') as f:
        f.write(html)
    try:
        subprocess.run(['chromium', '--headless=new', '--no-sandbox', '--disable-gpu', '--no-pdf-header-footer',
                        f'--print-to-pdf={out}', f'file://{f.name}'], check=True, capture_output=True)
    finally:
        pathlib.Path(f.name).unlink()

render(source)
pages = subprocess.run(['pdftotext', '-layout', str(out), '-'], check=True, capture_output=True, text=True).stdout.split('\f')
titles = dict(re.findall(r'<h2 id="s(\d+)">\d+\. (.*?)</h2>', source))
starts = {}
for number, text in enumerate(pages, 1):
    if number <= 2:
        continue  # the cover and the contents page list the titles too
    flat = ' '.join(text.split())
    for key, title in titles.items():
        plain = re.sub(r'&amp;', '&', title)
        if key not in starts and flat.startswith(f'{key}. {plain}'):
            starts[key] = number

filled = re.sub(r'<span class="pg" data-for="(\d+)">\d*</span>',
                lambda m: f'<span class="pg" data-for="{m.group(1)}">{starts.get(m.group(1), "?")}</span>', source)
render(filled)
print(f'{out.name}: {len(pages) - 1} pages; sections start on', starts)
