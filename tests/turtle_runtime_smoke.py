"""Run against the local Turtle build. See turtle_output_smoke.py setup."""
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright


turtle_url = os.environ.get("TURTLE_TEST_URL", "http://127.0.0.1:4173")
task = "runtime-smoke"


class LessonHost(BaseHTTPRequestHandler):
    def do_GET(self):
        body = (
            '<meta charset="utf-8">'
            f'<iframe title="Урок Turtle" src="{turtle_url}/?task={task}&blank=1" width="1000" height="460"></iframe>'
        ).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


with ThreadingHTTPServer(("127.0.0.1", 0), LessonHost) as server, sync_playwright() as runtime:
    Thread(target=server.serve_forever, daemon=True).start()
    browser = runtime.chromium.launch(
        executable_path=os.environ.get("CHROMIUM"),
        args=["--no-proxy-server"],
    )
    page = browser.new_page(viewport={"width": 1180, "height": 700})
    page_errors = []
    page.on("pageerror", lambda error: page_errors.append(str(error)))
    page.goto(f"http://127.0.0.1:{server.server_port}/test-lesson")
    lesson = page.frame_locator("iframe")
    editor = lesson.locator(".cm-content")
    log = lesson.get_by_role("log", name="Вывод Python")
    canvas = lesson.locator("#turtle-canvas")
    status = lesson.locator("#status-bar")
    dialog = lesson.get_by_role("dialog")
    field = dialog.get_by_role("textbox")

    def start(code):
        editor.fill(code)
        lesson.locator("#run-btn").click()

    def done():
        expect(status).to_have_text("Готово", timeout=10000)

    start('import turtle\nprint(turtle.Screen().numinput("Фигура", "Число сторон", 5, minval=3, maxval=10))')
    expect(dialog).to_be_visible()
    expect(field).to_be_focused()
    expect(field).to_have_value("5")
    for value, error in [("не число", "Введите число"), ("2", "не меньше 3"), ("11", "не больше 10")]:
        field.fill(value)
        field.press("Enter")
        expect(dialog.get_by_role("alert")).to_contain_text(error)
        expect(dialog).to_be_visible()
    field.fill("6.5")
    field.press("Enter")
    done()
    expect(log).to_have_text("6.5")
    expect(canvas).to_be_focused()

    start('import turtle\nprint(turtle.numinput("Отмена", "Число") is None)')
    expect(dialog).to_be_visible()
    dialog.get_by_role("button", name="Отмена").click()
    done()
    expect(log).to_have_text("True")

    start('import turtle\nchoice = turtle.Screen().textinput("Развилки", "Куда?")\nprint("путь:" + choice if choice in ("лес", "замок") else "неизвестно")')
    expect(dialog).to_be_visible()
    field.fill("море")
    field.press("Enter")
    done()
    expect(log).to_have_text("неизвестно")
    lesson.locator("#run-btn").click()
    expect(dialog).to_be_visible()
    field.fill("лес")
    field.press("Enter")
    done()
    expect(log).to_have_text("путь:лес")

    start('import turtle\nanswer = turtle.textinput("Отмена", "Куда?")\nprint(answer is None)')
    expect(dialog).to_be_visible()
    dialog.press("Escape")
    done()
    expect(log).to_have_text("True")
    start('print(input("Как тебя зовут?"))')
    field.fill("Ученик")
    field.press("Enter")
    done()
    expect(log).to_have_text("Ученик")

    start('''import turtle
s = turtle.Screen()
def old_key():
    print("old-key")
def old_click(x, y):
    print("old-click")
def old_timer():
    print("old-timer")
s.onkey(old_key, "Right")
s.onscreenclick(old_click)
s.listen()
s.ontimer(old_timer, 700)
''')
    done()
    start('''import turtle
s = turtle.Screen()
def key():
    print("key")
def click(x, y):
    print("click", round(x), round(y))
def timer_a():
    print("timer-a")
def timer_b():
    print("timer-b")
s.onkey(key, "Right")
s.onscreenclick(click)
s.listen()
s.ontimer(timer_a, 75)
s.ontimer(timer_b, t=100)
''')
    done()
    expect(canvas).to_be_focused()
    page.keyboard.press("ArrowRight")
    canvas.click()
    expect(log).to_contain_text("timer-b")
    expect(log).to_contain_text("timer-a")
    expect(log).to_contain_text("click")
    # Give the old callback until after its scheduled deadline to leak.
    page.wait_for_timeout(750)
    output = log.text_content().splitlines()
    assert output.count("key") == 1
    assert sum(line.startswith("click ") for line in output) == 1
    assert output.count("timer-a") == output.count("timer-b") == 1
    assert not any(line.startswith("old-") for line in output)

    game = '''import turtle
s = turtle.Screen()
round_number = 0

def restart():
    global round_number
    round_number += 1
    this_round = round_number
    state = {"remaining": 2}
    def tick():
        if this_round != round_number:
            return
        print(this_round, state["remaining"])
        if state["remaining"] > 0:
            state["remaining"] -= 1
            s.ontimer(tick, 45)
    tick()

s.onkey(restart, "r")
s.listen()
restart()
'''
    start(game)
    done()
    expect(log).to_contain_text("1 0")
    page.keyboard.press("r")
    expect(log).to_contain_text("2 0")
    assert log.text_content().splitlines() == ["1 2", "1 1", "1 0", "2 2", "2 1", "2 0"]

    # Test the actual Save button (JSON download), as well as local restoration.
    with page.expect_download() as downloaded:
        lesson.locator("#save-btn").click()
    data = json.loads(Path(downloaded.value.path()).read_text())
    assert data["taskId"] == task and data["code"] == game
    page.reload()
    expect(log).to_contain_text("1 0", timeout=10000)
    with page.expect_download() as downloaded_after_reload:
        lesson.locator("#save-btn").click()
    restored = json.loads(Path(downloaded_after_reload.value.path()).read_text())
    assert restored["taskId"] == task and restored["code"] == game
    assert not page_errors, page_errors
    browser.close()

print("Turtle runtime browser smoke passed")
