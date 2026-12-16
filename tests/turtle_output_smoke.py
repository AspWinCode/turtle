"""Browser smoke test: npm run preview -- --host 127.0.0.1, then run this file.

Requires Python Playwright and Chromium (set CHROMIUM to a system executable
if not using the installed Playwright browser). No production data is used.
"""
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

from playwright.sync_api import expect, sync_playwright


turtle_url = os.environ.get("TURTLE_TEST_URL", "http://127.0.0.1:4173")
class LessonHost(BaseHTTPRequestHandler):
    def do_GET(self):
        body = (
            '<meta charset="utf-8">'
            f'<iframe title="Урок Turtle" src="{turtle_url}/?task=stdout-smoke&blank=1" width="1000" height="460"></iframe>'
        ).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


with ThreadingHTTPServer(("127.0.0.1", 0), LessonHost) as server, sync_playwright() as runtime:
    Thread(target=server.serve_forever, daemon=True).start()
    host_url = f"http://127.0.0.1:{server.server_port}/test-lesson"
    browser = runtime.chromium.launch(
        executable_path=os.environ.get("CHROMIUM"),
        args=["--no-proxy-server"],
    )
    page = browser.new_page(viewport={"width": 1180, "height": 700})
    page.goto(host_url)
    lesson = page.frame_locator('iframe[title="Урок Turtle"]')
    log = lesson.get_by_role("log", name="Вывод Python")
    editor = lesson.locator(".cm-content")
    expect(lesson.get_by_role("heading", name="Вывод Python")).to_be_visible()
    expect(lesson.locator("#python-output-empty")).to_contain_text("print()")
    run = lesson.get_by_role("button", name="▶ Запустить")

    def execute(code):
        editor.fill(code)
        run.click()
        expect(run).to_be_enabled(timeout=15000)

    execute('print("Привет!")\nprint(2 + 3)\nprint("<b>текст</b>")')
    expect(log).to_be_visible()
    assert log.text_content() == "Привет!\n5\n<b>текст</b>\n"
    assert log.locator("b").count() == 0
    before_size = lesson.locator("#turtle-canvas").bounding_box()
    execute('print("одна строка", end=" / ")\nprint("продолжение")')
    assert log.text_content() == "одна строка / продолжение\n"
    assert lesson.locator("#turtle-canvas").bounding_box() == before_size

    execute('print("до ошибки")\nraise ValueError("проверка")')
    assert log.text_content() == "до ошибки\n"
    expect(lesson.locator("#status-bar")).to_contain_text("ValueError")

    execute('print("А" * 17000)\nprint("конец")')
    long_output = log.text_content()
    assert long_output.startswith("[Начало вывода скрыто]\n")
    assert long_output.endswith("конец\n")
    assert len(long_output.split("\n", 1)[1]) == 16_384

    execute('import turtle\nturtle.speed(0)\nturtle.forward(25)\nprint("Метка")')
    expect(log).to_have_text("Метка")
    assert lesson.locator("#turtle-canvas canvas").count() >= 1
    lesson.get_by_role("button", name="🧩 Блоки").click()
    expect(lesson.locator("#python-output")).to_be_hidden()
    run.click()
    expect(run).to_be_enabled(timeout=15000)
    assert lesson.locator("#turtle-canvas canvas").count() >= 1
    lesson.get_by_role("button", name="⌨️ Код").click()
    expect(lesson.locator("#python-output-empty")).to_be_visible()

    page.reload()
    expect(log).to_have_text("Метка", timeout=15000)
    lesson.get_by_role("button", name="🧹 Очистить").click()
    expect(lesson.locator("#python-output-empty")).to_be_visible()
    expect(log).to_be_hidden()

    page.get_by_title("Урок Turtle").evaluate(
        "(frame, url) => { frame.src = url + '/?task=stdout-other&blank=1' }", turtle_url
    )
    expect(lesson.locator("#python-output-empty")).to_be_visible()
    expect(editor).to_have_text("")
    browser.close()

print("Turtle Python output browser smoke passed")
